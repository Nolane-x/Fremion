/**
 * Manim Animation Library & Attention FX Primitives (Wave 8 Milestone 1 / ADR-031)
 *
 * - Combinators (re-exported from `src/core/choreography.js`):
 *   animationGroup, laggedStart, laggedStartMap, succession
 * - Attention FX primitives (meta.allowOverlap = true, baseAlpha-respecting):
 *   CircumscribeRing, FlashBurst, FocusRing, BroadcastRipple
 * - Attention FX animations:
 *   indicate, circumscribe, wiggle, focusOn, flash, broadcast, applyWave
 * - Creation / Destruction animations:
 *   create, uncreate, drawBorderThenFill, growFromCenter, growFromPoint, growFromEdge,
 *   growArrow, spinInFromNothing, spiralIn, shrinkToCenter, addTextLetterByLetter,
 *   showIncreasingSubsets
 * - Transforms & Homotopy:
 *   replacementTransform, transformFromCopy, fadeTransform, transformMatchingShapes,
 *   swap, cyclicReplace, restore, homotopy, complexHomotopy
 *
 * 100% browser-safe ESM, zero Math.random/Date.now, deterministic seek invariance.
 */

import { Node, deepClone, invertMatrix, transformPoint } from '../core/node.js';
import { PALETTE } from '../core/palette.js';
import { clamp, lerp, thereAndBack, wiggleRate } from '../core/easing.js';
import { VectorPath, alignPaths, cubicLength, cubicBounds, splitCubicAt, isGradientDescriptor } from './vector-path.js';
import { alignContours } from './contour-morph.js';

export {
  animationGroup,
  laggedStart,
  laggedStartMap,
  succession,
} from '../core/choreography.js';

const EPS = 1e-9;
const TWO_PI = Math.PI * 2;
const GRAPHEME_SEGMENTER = new Intl.Segmenter('vi', { granularity: 'grapheme' });

function normZero(v) {
  return Math.abs(v) < 1e-12 ? 0 : v;
}

function assertTimeline(timeline, fnName) {
  if (!timeline || typeof timeline !== 'object' || typeof timeline.action !== 'function' || typeof timeline.to !== 'function') {
    throw new TypeError(`${fnName} requires a Timeline instance`);
  }
}

function assertNode(node, fnName, argName = 'node') {
  if (!(node instanceof Node)) {
    throw new TypeError(`${fnName} requires a Node instance for "${argName}", got ${node === null ? 'null' : typeof node}`);
  }
}

function assertFiniteNum(val, fnName, argName) {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new RangeError(`${fnName} "${argName}" must be a finite number, got ${val}`);
  }
  return val;
}

function resolveDuration(opts, fallback = 0.7) {
  const d = opts?.duration ?? fallback;
  if (typeof d !== 'number' || !Number.isFinite(d) || d <= 0) {
    throw new RangeError(`Animation duration must be a finite number > 0, got ${d}`);
  }
  return d;
}

function resolveStartTime(timeline, opts) {
  if (opts?.at !== undefined) {
    const a = Number(opts.at);
    if (!Number.isFinite(a) || a < 0) {
      throw new RangeError(`Animation "at" must be a finite number >= 0, got ${opts.at}`);
    }
    return a;
  }
  return timeline.cursor;
}

function resolveSfx(opts, defaultPreset) {
  if (opts?.sfx === false || opts?.sfx === null) return undefined;
  return opts?.sfx !== undefined ? opts.sfx : defaultPreset;
}

function hasEarlierOpForTarget(timeline, target, startTime) {
  if (!timeline) return false;
  for (const tw of timeline.tweens || []) {
    if (tw.target === target && tw.start <= startTime + EPS) return true;
  }
  for (const ac of timeline.actions || []) {
    if (ac.target === target && ac.start <= startTime + EPS) return true;
    if (Array.isArray(ac.meta?.targets) && ac.meta.targets.includes(target) && ac.start <= startTime + EPS) return true;
  }
  return false;
}

function parseCssColor(str) {
  if (typeof str !== 'string') return null;
  const s = str.trim();
  if (s.toLowerCase() === 'transparent') {
    return { r: 0, g: 0, b: 0, a: 0 };
  }
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
      if ([r, g, b, a].some(Number.isNaN)) return null;
      return { r, g, b, a };
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      if ([r, g, b, a].some(Number.isNaN)) return null;
      return { r, g, b, a };
    }
    return null;
  }
  const m = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
  if (m) {
    const r = clamp(Number(m[1]), 0, 255);
    const g = clamp(Number(m[2]), 0, 255);
    const b = clamp(Number(m[3]), 0, 255);
    const a = m[4] !== undefined ? clamp(Number(m[4]), 0, 1) : 1;
    if ([r, g, b, a].some(Number.isNaN)) return null;
    return { r, g, b, a };
  }
  return null;
}

function formatCssColor({ r, g, b, a }) {
  const ri = Math.round(clamp(r, 0, 255));
  const gi = Math.round(clamp(g, 0, 255));
  const bi = Math.round(clamp(b, 0, 255));
  if (a >= 0.9999) {
    const h = (n) => n.toString(16).padStart(2, '0');
    return `#${h(ri)}${h(gi)}${h(bi)}`;
  }
  return `rgba(${ri}, ${gi}, ${bi}, ${Number(clamp(a, 0, 1).toFixed(4))})`;
}

function sampleStopsAt(stops, offset) {
  if (!stops || stops.length === 0) return { r: 255, g: 255, b: 255, a: 1 };
  const u = clamp(offset, 0, 1);
  if (u <= stops[0].offset) return parseCssColor(stops[0].color) ?? { r: 255, g: 255, b: 255, a: 1 };
  const last = stops[stops.length - 1];
  if (u >= last.offset) return parseCssColor(last.color) ?? { r: 255, g: 255, b: 255, a: 1 };
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (u >= a.offset && u <= b.offset) {
      const span = b.offset - a.offset;
      const frac = span > 1e-12 ? clamp((u - a.offset) / span, 0, 1) : 0;
      const pA = parseCssColor(a.color) ?? { r: 255, g: 255, b: 255, a: 1 };
      const pB = parseCssColor(b.color) ?? { r: 255, g: 255, b: 255, a: 1 };
      return {
        r: lerp(pA.r, pB.r, frac),
        g: lerp(pA.g, pB.g, frac),
        b: lerp(pA.b, pB.b, frac),
        a: lerp(pA.a, pB.a, frac),
      };
    }
  }
  return parseCssColor(last.color) ?? { r: 255, g: 255, b: 255, a: 1 };
}

function promoteSolidForBlend(solidColor, template) {
  const stops = template.stops.map((s) => ({ offset: s.offset, color: solidColor }));
  if (template.__fmGradient === 'linear') {
    return {
      __fmGradient: 'linear',
      units: template.units ?? 'objectBoundingBox',
      x0: template.x0,
      y0: template.y0,
      x1: template.x1,
      y1: template.y1,
      stops,
    };
  }
  return {
    __fmGradient: 'radial',
    units: template.units ?? 'objectBoundingBox',
    x0: template.x0,
    y0: template.y0,
    r0: template.r0,
    x1: template.x1,
    y1: template.y1,
    r1: template.r1,
    stops,
  };
}

function blendColor(cA, cB, alpha) {
  if (alpha <= 1e-6) return typeof cA === 'object' && cA !== null ? deepClone(cA) : cA;
  if (alpha >= 1 - 1e-6) return typeof cB === 'object' && cB !== null ? deepClone(cB) : cB;
  const gA = isGradientDescriptor(cA);
  const gB = isGradientDescriptor(cB);
  if (gA || gB) {
    const a = gA ? cA : (typeof cA === 'string' && parseCssColor(cA) ? promoteSolidForBlend(cA, cB) : null);
    const b = gB ? cB : (typeof cB === 'string' && parseCssColor(cB) ? promoteSolidForBlend(cB, cA) : null);
    if (a && b && a.__fmGradient === b.__fmGradient && (a.units ?? 'objectBoundingBox') === (b.units ?? 'objectBoundingBox')) {
      let stops;
      if (a.stops.length === b.stops.length) {
        stops = a.stops.map((sA, idx) => {
          const sB = b.stops[idx];
          const pA = parseCssColor(sA.color) ?? { r: 255, g: 255, b: 255, a: 1 };
          const pB = parseCssColor(sB.color) ?? { r: 255, g: 255, b: 255, a: 1 };
          const rawOff = lerp(sA.offset, sB.offset, alpha);
          const off = Number.isFinite(rawOff) ? clamp(rawOff, 0, 1) : 0;
          return {
            offset: normZero(off),
            color: formatCssColor({
              r: lerp(pA.r, pB.r, alpha),
              g: lerp(pA.g, pB.g, alpha),
              b: lerp(pA.b, pB.b, alpha),
              a: lerp(pA.a, pB.a, alpha),
            }),
            _idx: idx,
          };
        });
        if (alpha < 0 || alpha > 1) {
          stops.sort((u, v) => (u.offset - v.offset) || (u._idx - v._idx));
        }
        stops = stops.map(({ offset, color }) => ({ offset, color }));
      } else {
        const offsets = [];
        for (const s of [...a.stops, ...b.stops]) {
          if (!offsets.some((u) => Math.abs(u - s.offset) < 1e-9)) offsets.push(s.offset);
        }
        offsets.sort((u, v) => u - v);
        stops = offsets.map((u) => {
          const pA = sampleStopsAt(a.stops, u);
          const pB = sampleStopsAt(b.stops, u);
          return {
            offset: normZero(clamp(u, 0, 1)),
            color: formatCssColor({
              r: lerp(pA.r, pB.r, alpha),
              g: lerp(pA.g, pB.g, alpha),
              b: lerp(pA.b, pB.b, alpha),
              a: lerp(pA.a, pB.a, alpha),
            }),
          };
        });
      }
      if (a.__fmGradient === 'linear') {
        return {
          __fmGradient: 'linear',
          units: a.units ?? 'objectBoundingBox',
          x0: normZero(lerp(a.x0, b.x0, alpha)),
          y0: normZero(lerp(a.y0, b.y0, alpha)),
          x1: normZero(lerp(a.x1, b.x1, alpha)),
          y1: normZero(lerp(a.y1, b.y1, alpha)),
          stops,
        };
      }
      return {
        __fmGradient: 'radial',
        units: a.units ?? 'objectBoundingBox',
        x0: normZero(lerp(a.x0, b.x0, alpha)),
        y0: normZero(lerp(a.y0, b.y0, alpha)),
        r0: normZero(Math.max(0, lerp(a.r0, b.r0, alpha))),
        x1: normZero(lerp(a.x1, b.x1, alpha)),
        y1: normZero(lerp(a.y1, b.y1, alpha)),
        r1: normZero(Math.max(1e-6, lerp(a.r1, b.r1, alpha))),
        stops,
      };
    }
    const chosen = alpha >= 0.5 ? cB : cA;
    return typeof chosen === 'object' && chosen !== null ? deepClone(chosen) : chosen;
  }
  const pA = parseCssColor(cA);
  const pB = parseCssColor(cB);
  if (pA && pB) {
    return formatCssColor({
      r: lerp(pA.r, pB.r, alpha),
      g: lerp(pA.g, pB.g, alpha),
      b: lerp(pA.b, pB.b, alpha),
      a: lerp(pA.a, pB.a, alpha),
    });
  }
  return alpha >= 0.5 ? cB : cA;
}

function evalChordArc(x0, y0, x1, y1, p, pathArc) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const distSq = dx * dx + dy * dy;
  const halfAngle = pathArc * 0.5;
  if (distSq < 1e-12 || Math.abs(Math.sin(halfAngle)) < 1e-4) {
    return { x: lerp(x0, x1, p), y: lerp(y0, y1, p) };
  }
  const mx = (x0 + x1) * 0.5;
  const my = (y0 + y1) * 0.5;
  const cotHalf = Math.cos(halfAngle) / Math.sin(halfAngle);
  const ox = mx - 0.5 * dy * cotHalf;
  const oy = my + 0.5 * dx * cotHalf;
  const theta = p * pathArc;
  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);
  const vx = x0 - ox;
  const vy = y0 - oy;
  return {
    x: ox + vx * cosT - vy * sinT,
    y: oy + vx * sinT + vy * cosT,
  };
}

function resolveTargetCenter(targetOrPoint, fnName) {
  if (targetOrPoint instanceof Node) {
    const wb = targetOrPoint.getWorldBounds();
    if (wb.width > 0 || wb.height > 0) {
      return { x: wb.x + wb.width * 0.5, y: wb.y + wb.height * 0.5, bounds: wb };
    }
    const wp = targetOrPoint.getWorldPosition();
    return { x: wp.x, y: wp.y, bounds: { x: wp.x, y: wp.y, width: 0, height: 0 } };
  }
  if (Array.isArray(targetOrPoint) && targetOrPoint.length >= 2) {
    assertFiniteNum(targetOrPoint[0], fnName, 'point[0]');
    assertFiniteNum(targetOrPoint[1], fnName, 'point[1]');
    return { x: targetOrPoint[0], y: targetOrPoint[1], bounds: null };
  }
  if (targetOrPoint && typeof targetOrPoint === 'object') {
    assertFiniteNum(targetOrPoint.x, fnName, 'point.x');
    assertFiniteNum(targetOrPoint.y, fnName, 'point.y');
    return { x: targetOrPoint.x, y: targetOrPoint.y, bounds: null };
  }
  throw new TypeError(`${fnName} expects a Node, { x, y }, or [x, y]`);
}

function worldPointToParentLocal(parentNode, wx, wy) {
  if (parentNode && typeof parentNode.getWorldMatrix === 'function') {
    const inv = invertMatrix(parentNode.getWorldMatrix());
    if (inv) {
      return transformPoint(inv, wx, wy);
    }
  }
  return { x: wx, y: wy };
}

function worldBoundsToParentLocal(parentNode, wb) {
  const cx = wb.x + wb.width * 0.5;
  const cy = wb.y + wb.height * 0.5;
  if (parentNode && typeof parentNode.getWorldMatrix === 'function') {
    const inv = invertMatrix(parentNode.getWorldMatrix());
    if (inv) {
      const center = transformPoint(inv, cx, cy);
      const corners = [
        transformPoint(inv, wb.x, wb.y),
        transformPoint(inv, wb.x + wb.width, wb.y),
        transformPoint(inv, wb.x + wb.width, wb.y + wb.height),
        transformPoint(inv, wb.x, wb.y + wb.height),
      ];
      const minX = Math.min(...corners.map((c) => c.x));
      const maxX = Math.max(...corners.map((c) => c.x));
      const minY = Math.min(...corners.map((c) => c.y));
      const maxY = Math.max(...corners.map((c) => c.y));
      return { x: center.x, y: center.y, width: maxX - minX, height: maxY - minY };
    }
  }
  return { x: cx, y: cy, width: wb.width, height: wb.height };
}

function isHudDescendant(node, stage = null) {
  if (!(node instanceof Node)) return false;
  const st = stage || node._stage;
  let curr = node;
  while (curr) {
    if ((st && curr === st.hud) || curr.id === 'stage_hud') {
      return true;
    }
    curr = curr.parent;
  }
  return false;
}

function mountOverlayNode(overlayNode, targetOrPoint, opts = {}) {
  const targetIsNode = targetOrPoint instanceof Node;
  const mountOnStage = (st) => {
    if (targetIsNode && isHudDescendant(targetOrPoint, st) && typeof st.addHud === 'function') {
      st.addHud(overlayNode);
      return;
    }
    if (targetIsNode && typeof targetOrPoint.getEffectiveParallax === 'function') {
      overlayNode.parallax = targetOrPoint.getEffectiveParallax();
    }
    st.add(overlayNode);
  };
  if (opts.stage && typeof opts.stage.add === 'function') {
    mountOnStage(opts.stage);
    return;
  }
  if (opts.parent && typeof opts.parent.add === 'function') {
    opts.parent.add(overlayNode);
    return;
  }
  if (targetIsNode) {
    if (targetOrPoint._stage && typeof targetOrPoint._stage.add === 'function') {
      mountOnStage(targetOrPoint._stage);
      return;
    }
    if (targetOrPoint.parent && typeof targetOrPoint.parent.add === 'function') {
      targetOrPoint.parent.add(overlayNode);
    }
  }
}

function traceEllipseOrCircle(ctx, rx, ry, startAngle, endAngle) {
  if (typeof ctx.ellipse === 'function') {
    ctx.ellipse(0, 0, rx, ry, 0, startAngle, endAngle);
    return;
  }
  const steps = Math.max(12, Math.ceil((Math.abs(endAngle - startAngle) / TWO_PI) * 64));
  for (let i = 0; i <= steps; i++) {
    const a = lerp(startAngle, endAngle, i / steps);
    const px = Math.cos(a) * rx;
    const py = Math.sin(a) * ry;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
}

function buildRoundedRectPolyline(w, h, r, segsPerCorner = 6) {
  const hw = w * 0.5;
  const hh = h * 0.5;
  const rr = clamp(r, 0, Math.min(hw, hh));
  const pts = [];
  if (rr <= 1e-6) {
    pts.push(
      { x: -hw, y: -hh },
      { x: hw, y: -hh },
      { x: hw, y: hh },
      { x: -hw, y: hh },
      { x: -hw, y: -hh },
    );
    return pts;
  }
  const corners = [
    { cx: hw - rr, cy: -hh + rr, a0: -Math.PI * 0.5, a1: 0 },
    { cx: hw - rr, cy: hh - rr, a0: 0, a1: Math.PI * 0.5 },
    { cx: -hw + rr, cy: hh - rr, a0: Math.PI * 0.5, a1: Math.PI },
    { cx: -hw + rr, cy: -hh + rr, a0: Math.PI, a1: Math.PI * 1.5 },
  ];
  for (const c of corners) {
    for (let i = 0; i <= segsPerCorner; i++) {
      const a = lerp(c.a0, c.a1, i / segsPerCorner);
      pts.push({ x: c.cx + Math.cos(a) * rr, y: c.cy + Math.sin(a) * rr });
    }
  }
  pts.push({ x: pts[0].x, y: pts[0].y });
  return pts;
}

function drawPolylineWindow(ctx, pts, t0, t1) {
  if (pts.length < 2 || t1 <= t0 + 1e-6) return;
  const cum = new Float64Array(pts.length);
  for (let i = 1; i < pts.length; i++) {
    cum[i] = cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  const total = cum[pts.length - 1];
  if (total <= 1e-9) return;
  const d0 = clamp(t0, 0, 1) * total;
  const d1 = clamp(t1, 0, 1) * total;

  const sampleDist = (d) => {
    for (let i = 1; i < pts.length; i++) {
      if (d <= cum[i] + 1e-9 || i === pts.length - 1) {
        const span = cum[i] - cum[i - 1];
        const u = span > 1e-9 ? clamp((d - cum[i - 1]) / span, 0, 1) : 0;
        return { x: lerp(pts[i - 1].x, pts[i].x, u), y: lerp(pts[i - 1].y, pts[i].y, u) };
      }
    }
    return pts[pts.length - 1];
  };

  ctx.beginPath();
  const startPt = sampleDist(d0);
  ctx.moveTo(startPt.x, startPt.y);
  for (let i = 1; i < pts.length; i++) {
    if (cum[i] > d0 + 1e-9 && cum[i] < d1 - 1e-9) {
      ctx.lineTo(pts[i].x, pts[i].y);
    }
  }
  const endPt = sampleDist(d1);
  ctx.lineTo(endPt.x, endPt.y);
  ctx.stroke();
}

// ============================================================================
// Attention FX Visual Primitives (all meta.allowOverlap: true + baseAlpha safe)
// ============================================================================

export class CircumscribeRing extends Node {
  constructor(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const shape = safeOpts.shape ?? 'rect';
    if (shape !== 'rect' && shape !== 'circle') {
      throw new RangeError(`CircumscribeRing shape must be 'rect' or 'circle', got "${shape}"`);
    }
    super({
      idPrefix: 'circumscribe',
      ...safeOpts,
      meta: { ...(safeOpts.meta || {}), allowOverlap: true },
    });

    this.width = Math.max(4, assertFiniteNum(safeOpts.width ?? 160, 'CircumscribeRing', 'width'));
    this.height = Math.max(4, assertFiniteNum(safeOpts.height ?? 80, 'CircumscribeRing', 'height'));
    this.buff = Math.max(0, assertFiniteNum(safeOpts.buff ?? 14, 'CircumscribeRing', 'buff'));
    this.shape = shape;
    this.color = safeOpts.color ?? PALETTE.accentAmber;
    this.strokeWidth = Math.max(0.5, assertFiniteNum(safeOpts.strokeWidth ?? 3, 'CircumscribeRing', 'strokeWidth'));
    this.cornerRadius = Math.max(0, assertFiniteNum(safeOpts.cornerRadius ?? 8, 'CircumscribeRing', 'cornerRadius'));
    this.progress = clamp(assertFiniteNum(safeOpts.progress ?? 0, 'CircumscribeRing', 'progress'), 0, 1);
    this.fadeOut = safeOpts.fadeOut !== false;
  }

  getLocalBounds() {
    const w = this.width + this.buff * 2;
    const h = this.height + this.buff * 2;
    return {
      x: normZero(-w * 0.5),
      y: normZero(-h * 0.5),
      width: normZero(w),
      height: normZero(h),
    };
  }

  draw(ctx) {
    const p = clamp(Number(this.progress ?? 0), 0, 1);
    if (p <= 1e-4 || (this.fadeOut && p >= 1 - 1e-4)) return;

    const w = this.width + this.buff * 2;
    const h = this.height + this.buff * 2;

    // 0 -> 0.5 draws contour in (0..1); 0.5 -> 1.0 erases tail out (0..1) when fadeOut is true
    const t0 = this.fadeOut ? clamp((p - 0.5) * 2, 0, 1) : 0;
    const t1 = this.fadeOut ? clamp(p * 2, 0, 1) : p;
    if (t1 <= t0 + 1e-5) return;

    const env = this.fadeOut ? Math.sin(p * Math.PI) : 1;
    const baseAlpha = ctx.globalAlpha;

    ctx.save();
    ctx.globalAlpha = baseAlpha * clamp(env * 1.15, 0, 1);
    ctx.strokeStyle = this.color;
    ctx.lineWidth = this.strokeWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (this.shape === 'circle') {
      const rx = w * 0.5;
      const ry = h * 0.5;
      ctx.beginPath();
      traceEllipseOrCircle(
        ctx,
        rx,
        ry,
        -Math.PI * 0.5 + t0 * TWO_PI,
        -Math.PI * 0.5 + t1 * TWO_PI,
      );
      ctx.stroke();
    } else {
      const pts = buildRoundedRectPolyline(w, h, this.cornerRadius);
      drawPolylineWindow(ctx, pts, t0, t1);
    }
    ctx.restore();
  }
}

export class FlashBurst extends Node {
  constructor(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const numLines = Math.floor(safeOpts.numLines ?? 12);
    if (!Number.isFinite(numLines) || numLines < 2) {
      throw new RangeError(`FlashBurst numLines must be >= 2, got ${safeOpts.numLines}`);
    }
    super({
      idPrefix: 'flash_burst',
      ...safeOpts,
      meta: { ...(safeOpts.meta || {}), allowOverlap: true },
    });

    this.numLines = numLines;
    this.lineLength = Math.max(2, assertFiniteNum(safeOpts.lineLength ?? 28, 'FlashBurst', 'lineLength'));
    this.flashRadius = Math.max(4, assertFiniteNum(safeOpts.flashRadius ?? 52, 'FlashBurst', 'flashRadius'));
    this.color = safeOpts.color ?? PALETTE.accentAmber;
    this.strokeWidth = Math.max(0.5, assertFiniteNum(safeOpts.strokeWidth ?? 2.5, 'FlashBurst', 'strokeWidth'));
    this.progress = clamp(assertFiniteNum(safeOpts.progress ?? 0, 'FlashBurst', 'progress'), 0, 1);
  }

  getLocalBounds() {
    const maxR = this.flashRadius + this.lineLength;
    return {
      x: normZero(-maxR),
      y: normZero(-maxR),
      width: normZero(maxR * 2),
      height: normZero(maxR * 2),
    };
  }

  draw(ctx) {
    const p = clamp(Number(this.progress ?? 0), 0, 1);
    if (p <= 1e-4 || p >= 1 - 1e-4) return;

    const head = lerp(this.flashRadius * 0.35, this.flashRadius + this.lineLength, clamp(p * 1.25, 0, 1));
    const tail = lerp(this.flashRadius * 0.35, this.flashRadius + this.lineLength, clamp((p - 0.25) / 0.75, 0, 1));
    if (head <= tail + 1e-4) return;

    const env = Math.sin(p * Math.PI);
    const baseAlpha = ctx.globalAlpha;

    ctx.save();
    ctx.globalAlpha = baseAlpha * clamp(env * 1.2, 0, 1);
    ctx.strokeStyle = this.color;
    ctx.lineWidth = this.strokeWidth;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = 0; i < this.numLines; i++) {
      const a = (i / this.numLines) * TWO_PI;
      const cos = Math.cos(a);
      const sin = Math.sin(a);
      ctx.moveTo(cos * tail, sin * tail);
      ctx.lineTo(cos * head, sin * head);
    }
    ctx.stroke();
    ctx.restore();
  }
}

export class FocusRing extends Node {
  constructor(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    super({
      idPrefix: 'focus_ring',
      ...safeOpts,
      meta: { ...(safeOpts.meta || {}), allowOverlap: true },
    });

    this.startRadius = Math.max(4, assertFiniteNum(safeOpts.startRadius ?? 260, 'FocusRing', 'startRadius'));
    this.endRadius = Math.max(0, assertFiniteNum(safeOpts.endRadius ?? 6, 'FocusRing', 'endRadius'));
    this.color = safeOpts.color ?? PALETTE.accentSlate;
    this.strokeWidth = Math.max(0.5, assertFiniteNum(safeOpts.strokeWidth ?? 2.5, 'FocusRing', 'strokeWidth'));
    this.fillOpacity = clamp(assertFiniteNum(safeOpts.fillOpacity ?? 0.16, 'FocusRing', 'fillOpacity'), 0, 1);
    this.progress = clamp(assertFiniteNum(safeOpts.progress ?? 0, 'FocusRing', 'progress'), 0, 1);
  }

  _currentRadius() {
    const p = clamp(Number(this.progress ?? 0), 0, 1);
    return Math.max(0, lerp(this.startRadius, this.endRadius, p));
  }

  getLocalBounds() {
    const r = this._currentRadius();
    return {
      x: normZero(-r),
      y: normZero(-r),
      width: normZero(r * 2),
      height: normZero(r * 2),
    };
  }

  draw(ctx) {
    const p = clamp(Number(this.progress ?? 0), 0, 1);
    if (p <= 1e-4 || p >= 1 - 1e-4) return;
    const r = this._currentRadius();
    if (r <= 1e-3) return;

    const env = Math.sin(p * Math.PI);
    const baseAlpha = ctx.globalAlpha;

    ctx.save();
    if (this.fillOpacity > 0) {
      ctx.globalAlpha = baseAlpha * this.fillOpacity * env;
      ctx.fillStyle = this.color;
      ctx.beginPath();
      traceEllipseOrCircle(ctx, r, r, 0, TWO_PI);
      ctx.fill();
    }
    ctx.globalAlpha = baseAlpha * clamp(env * 1.1, 0, 1);
    ctx.strokeStyle = this.color;
    ctx.lineWidth = this.strokeWidth;
    ctx.beginPath();
    traceEllipseOrCircle(ctx, r, r, 0, TWO_PI);
    ctx.stroke();
    ctx.restore();
  }
}

export class BroadcastRipple extends Node {
  constructor(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const numRings = Math.floor(safeOpts.numRings ?? 5);
    if (!Number.isFinite(numRings) || numRings < 1) {
      throw new RangeError(`BroadcastRipple numRings must be >= 1, got ${safeOpts.numRings}`);
    }
    super({
      idPrefix: 'broadcast_ripple',
      ...safeOpts,
      meta: { ...(safeOpts.meta || {}), allowOverlap: true },
    });

    this.numRings = numRings;
    this.minRadius = Math.max(0, assertFiniteNum(safeOpts.minRadius ?? 10, 'BroadcastRipple', 'minRadius'));
    this.maxRadius = Math.max(this.minRadius + 1, assertFiniteNum(safeOpts.maxRadius ?? 220, 'BroadcastRipple', 'maxRadius'));
    this.color = safeOpts.color ?? PALETTE.accentSlate;
    this.strokeWidth = Math.max(0.5, assertFiniteNum(safeOpts.strokeWidth ?? 2, 'BroadcastRipple', 'strokeWidth'));
    this.progress = clamp(assertFiniteNum(safeOpts.progress ?? 0, 'BroadcastRipple', 'progress'), 0, 1);
  }

  getLocalBounds() {
    const r = this.maxRadius;
    return {
      x: normZero(-r),
      y: normZero(-r),
      width: normZero(r * 2),
      height: normZero(r * 2),
    };
  }

  draw(ctx) {
    const p = clamp(Number(this.progress ?? 0), 0, 1);
    if (p <= 1e-4 || p >= 1 - 1e-4) return;

    const baseAlpha = ctx.globalAlpha;
    const ringSpan = 1 / (1 + (this.numRings - 1) * 0.35);

    ctx.save();
    ctx.strokeStyle = this.color;
    for (let i = 0; i < this.numRings; i++) {
      const start = i * ringSpan * 0.35;
      const localP = (p - start) / ringSpan;
      if (localP <= 0 || localP >= 1) continue;
      const r = lerp(this.minRadius, this.maxRadius, localP);
      const ringAlpha = Math.sin(localP * Math.PI) * (1 - localP * 0.5);
      ctx.globalAlpha = baseAlpha * clamp(ringAlpha, 0, 1);
      ctx.lineWidth = Math.max(0.5, this.strokeWidth * (1 - localP * 0.55));
      ctx.beginPath();
      traceEllipseOrCircle(ctx, r, r, 0, TWO_PI);
      ctx.stroke();
    }
    ctx.restore();
  }
}

// ============================================================================
// Attention FX Animations
// ============================================================================

export function indicate(timeline, node, opts = {}) {
  assertTimeline(timeline, 'indicate');
  assertNode(node, 'indicate');
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const duration = resolveDuration(safeOpts, 0.7);
  const start = resolveStartTime(timeline, safeOpts);
  const scaleFactor = assertFiniteNum(safeOpts.scaleFactor ?? 1.2, 'indicate', 'scaleFactor');
  const color = safeOpts.color ?? PALETTE.accentAmber;
  const sfx = resolveSfx(safeOpts, 'ping');

  timeline.registerTarget(node);
  timeline.action(
    (p) => {
      const env = thereAndBack(clamp(p, 0, 1));
      const mul = lerp(1, scaleFactor, env);
      node.scaleX *= mul;
      node.scaleY *= mul;
      if (color) {
        const hasColor = typeof node.color === 'string' || isGradientDescriptor(node.color);
        const hasStroke = typeof node.stroke === 'string' || isGradientDescriptor(node.stroke);
        const hasFill = typeof node.fill === 'string' || isGradientDescriptor(node.fill);
        if (hasColor) {
          node.color = blendColor(node.color, color, env);
        }
        if (hasStroke) {
          node.stroke = blendColor(node.stroke, color, env);
        }
        if (hasFill && (hasColor || !hasStroke)) {
          node.fill = blendColor(node.fill, color, env);
        }
      }
    },
    {
      target: node,
      at: start,
      duration,
      ease: safeOpts.ease ?? 'linear',
      persist: true,
      advance: safeOpts.advance !== undefined ? safeOpts.advance : safeOpts.at === undefined,
      sfx,
      label: safeOpts.label ?? `indicate_${node.id}`,
    },
  );
  return timeline;
}

export function circumscribe(timeline, node, opts = {}) {
  assertTimeline(timeline, 'circumscribe');
  assertNode(node, 'circumscribe');
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const duration = resolveDuration(safeOpts, 0.9);
  const start = resolveStartTime(timeline, safeOpts);
  const sfx = resolveSfx(safeOpts, 'highlighter');

  const wb = node.getWorldBounds();
  const cx = wb.x + wb.width * 0.5;
  const cy = wb.y + wb.height * 0.5;

  const ring = new CircumscribeRing({
    x: cx,
    y: cy,
    width: Math.max(20, wb.width),
    height: Math.max(20, wb.height),
    buff: safeOpts.buff ?? 14,
    shape: safeOpts.shape ?? 'rect',
    color: safeOpts.color ?? PALETTE.accentAmber,
    strokeWidth: safeOpts.strokeWidth ?? 3,
    cornerRadius: safeOpts.cornerRadius ?? 8,
    fadeOut: safeOpts.fadeOut ?? true,
    opacity: 0,
    visible: false,
    progress: 0,
  });

  mountOverlayNode(ring, node, safeOpts);
  const initLocal = worldBoundsToParentLocal(ring.parent, wb);
  ring.x = initLocal.x;
  ring.y = initLocal.y;
  ring.width = Math.max(20, initLocal.width);
  ring.height = Math.max(20, initLocal.height);
  timeline.registerTarget(ring);

  timeline.action(
    (p) => {
      const curWb = node.getWorldBounds();
      const local = worldBoundsToParentLocal(ring.parent, curWb);
      ring.x = local.x;
      ring.y = local.y;
      ring.width = Math.max(20, local.width);
      ring.height = Math.max(20, local.height);
      const active = ring.fadeOut ? (p > 1e-5 && p < 1 - 1e-5) : (p > 1e-5);
      ring.visible = active;
      ring.opacity = active ? 1 : 0;
      ring.progress = clamp(p, 0, 1);
    },
    {
      target: ring,
      at: start,
      duration,
      ease: safeOpts.ease ?? 'linear',
      persist: true,
      advance: safeOpts.advance !== undefined ? safeOpts.advance : safeOpts.at === undefined,
      sfx,
      label: safeOpts.label ?? `circumscribe_${node.id}`,
    },
  );

  return { ring, node: ring, timeline };
}

export function wiggle(timeline, node, opts = {}) {
  assertTimeline(timeline, 'wiggle');
  assertNode(node, 'wiggle');
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const duration = resolveDuration(safeOpts, 0.8);
  const start = resolveStartTime(timeline, safeOpts);
  const scaleValue = assertFiniteNum(safeOpts.scaleValue ?? 1.1, 'wiggle', 'scaleValue');
  const rotationAngle = assertFiniteNum(safeOpts.rotationAngle ?? 0.06 * Math.PI, 'wiggle', 'rotationAngle');
  const nWiggles = assertFiniteNum(safeOpts.nWiggles ?? 6, 'wiggle', 'nWiggles');
  if (nWiggles <= 0) {
    throw new RangeError(`wiggle nWiggles must be > 0, got ${nWiggles}`);
  }
  const sfx = resolveSfx(safeOpts, 'tick');

  timeline.registerTarget(node);
  timeline.action(
    (p) => {
      const u = clamp(p, 0, 1);
      const scaleEnv = thereAndBack(u);
      const rotEnv = wiggleRate(u, nWiggles);
      const s = lerp(1, scaleValue, scaleEnv);
      node.scaleX *= s;
      node.scaleY *= s;
      node.rotation += rotationAngle * rotEnv;
    },
    {
      target: node,
      at: start,
      duration,
      ease: safeOpts.ease ?? 'linear',
      persist: true,
      advance: safeOpts.advance !== undefined ? safeOpts.advance : safeOpts.at === undefined,
      sfx,
      label: safeOpts.label ?? `wiggle_${node.id}`,
    },
  );
  return timeline;
}

export function focusOn(timeline, targetOrPoint, opts = {}) {
  assertTimeline(timeline, 'focusOn');
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const center = resolveTargetCenter(targetOrPoint, 'focusOn');
  const duration = resolveDuration(safeOpts, 0.65);
  const start = resolveStartTime(timeline, safeOpts);
  const sfx = resolveSfx(safeOpts, 'whooshSharp');

  const ring = new FocusRing({
    x: center.x,
    y: center.y,
    startRadius: safeOpts.startRadius ?? 260,
    endRadius: safeOpts.endRadius ?? 6,
    color: safeOpts.color ?? PALETTE.accentSlate,
    strokeWidth: safeOpts.strokeWidth ?? 2.5,
    fillOpacity: safeOpts.fillOpacity ?? 0.16,
    opacity: 0,
    visible: false,
    progress: 0,
  });

  mountOverlayNode(ring, targetOrPoint, safeOpts);
  const initFocusLocal = worldPointToParentLocal(ring.parent, center.x, center.y);
  ring.x = initFocusLocal.x;
  ring.y = initFocusLocal.y;
  timeline.registerTarget(ring);

  timeline.action(
    (p) => {
      if (targetOrPoint instanceof Node) {
        const cur = resolveTargetCenter(targetOrPoint, 'focusOn');
        const local = worldPointToParentLocal(ring.parent, cur.x, cur.y);
        ring.x = local.x;
        ring.y = local.y;
      }
      const active = p > 1e-5 && p < 1 - 1e-5;
      ring.visible = active;
      ring.opacity = active ? 1 : 0;
      ring.progress = clamp(p, 0, 1);
    },
    {
      target: ring,
      at: start,
      duration,
      ease: safeOpts.ease ?? 'power3.in',
      persist: true,
      advance: safeOpts.advance !== undefined ? safeOpts.advance : safeOpts.at === undefined,
      sfx,
      label: safeOpts.label ?? 'focusOn',
    },
  );

  return { ring, node: ring, timeline };
}

export function flash(timeline, targetOrPoint, opts = {}) {
  assertTimeline(timeline, 'flash');
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const center = resolveTargetCenter(targetOrPoint, 'flash');
  const duration = resolveDuration(safeOpts, 0.55);
  const start = resolveStartTime(timeline, safeOpts);
  const sfx = resolveSfx(safeOpts, 'spark');

  const burst = new FlashBurst({
    x: center.x,
    y: center.y,
    numLines: safeOpts.numLines ?? 12,
    lineLength: safeOpts.lineLength ?? 28,
    flashRadius: safeOpts.flashRadius ?? 52,
    color: safeOpts.color ?? PALETTE.accentAmber,
    strokeWidth: safeOpts.strokeWidth ?? 2.5,
    opacity: 0,
    visible: false,
    progress: 0,
  });

  mountOverlayNode(burst, targetOrPoint, safeOpts);
  const initFlashLocal = worldPointToParentLocal(burst.parent, center.x, center.y);
  burst.x = initFlashLocal.x;
  burst.y = initFlashLocal.y;
  timeline.registerTarget(burst);

  timeline.action(
    (p) => {
      if (targetOrPoint instanceof Node) {
        const cur = resolveTargetCenter(targetOrPoint, 'flash');
        const local = worldPointToParentLocal(burst.parent, cur.x, cur.y);
        burst.x = local.x;
        burst.y = local.y;
      }
      const active = p > 1e-5 && p < 1 - 1e-5;
      burst.visible = active;
      burst.opacity = active ? 1 : 0;
      burst.progress = clamp(p, 0, 1);
    },
    {
      target: burst,
      at: start,
      duration,
      ease: safeOpts.ease ?? 'power2.out',
      persist: true,
      advance: safeOpts.advance !== undefined ? safeOpts.advance : safeOpts.at === undefined,
      sfx,
      label: safeOpts.label ?? 'flash',
    },
  );

  return { burst, node: burst, timeline };
}

export function broadcast(timeline, targetOrPoint, opts = {}) {
  assertTimeline(timeline, 'broadcast');
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const center = resolveTargetCenter(targetOrPoint, 'broadcast');
  const duration = resolveDuration(safeOpts, 1.0);
  const start = resolveStartTime(timeline, safeOpts);
  const sfx = resolveSfx(safeOpts, 'ping');

  const ripple = new BroadcastRipple({
    x: center.x,
    y: center.y,
    numRings: safeOpts.numRings ?? 5,
    minRadius: safeOpts.minRadius ?? 10,
    maxRadius: safeOpts.maxRadius ?? 220,
    color: safeOpts.color ?? PALETTE.accentSlate,
    strokeWidth: safeOpts.strokeWidth ?? 2,
    opacity: 0,
    visible: false,
    progress: 0,
  });

  mountOverlayNode(ripple, targetOrPoint, safeOpts);
  const initRippleLocal = worldPointToParentLocal(ripple.parent, center.x, center.y);
  ripple.x = initRippleLocal.x;
  ripple.y = initRippleLocal.y;
  timeline.registerTarget(ripple);

  timeline.action(
    (p) => {
      if (targetOrPoint instanceof Node) {
        const cur = resolveTargetCenter(targetOrPoint, 'broadcast');
        const local = worldPointToParentLocal(ripple.parent, cur.x, cur.y);
        ripple.x = local.x;
        ripple.y = local.y;
      }
      const active = p > 1e-5 && p < 1 - 1e-5;
      ripple.visible = active;
      ripple.opacity = active ? 1 : 0;
      ripple.progress = clamp(p, 0, 1);
    },
    {
      target: ripple,
      at: start,
      duration,
      ease: safeOpts.ease ?? 'linear',
      persist: true,
      advance: safeOpts.advance !== undefined ? safeOpts.advance : safeOpts.at === undefined,
      sfx,
      label: safeOpts.label ?? 'broadcast',
    },
  );

  return { ripple, node: ripple, timeline };
}

export function applyWave(timeline, node, opts = {}) {
  assertTimeline(timeline, 'applyWave');
  assertNode(node, 'applyWave');
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const duration = resolveDuration(safeOpts, 0.9);
  const start = resolveStartTime(timeline, safeOpts);
  const amplitude = assertFiniteNum(safeOpts.amplitude ?? 20, 'applyWave', 'amplitude');
  const ripples = assertFiniteNum(safeOpts.ripples ?? 1, 'applyWave', 'ripples');
  const dir = safeOpts.direction ?? { x: 0, y: -1 };
  const dirX = assertFiniteNum(Array.isArray(dir) ? dir[0] : (dir.x ?? 0), 'applyWave', 'direction.x');
  const dirY = assertFiniteNum(Array.isArray(dir) ? dir[1] : (dir.y ?? -1), 'applyWave', 'direction.y');
  const dirMag = Math.hypot(dirX, dirY) || 1;
  const ux = dirX / dirMag;
  const uy = dirY / dirMag;
  const sfx = resolveSfx(safeOpts, 'whoosh');

  timeline.registerTarget(node);

  if (node instanceof VectorPath) {
    timeline.action(
      (p) => {
        const u = clamp(p, 0, 1);
        const env = thereAndBack(u);
        if (env <= 1e-6) return;
        const curSegs = node.segments;
        if (!Array.isArray(curSegs) || curSegs.length === 0) return;
        const lb = node.getLocalBounds();
        const span = Math.max(1, lb.width);
        const minX = lb.x;
        node.segments = curSegs.map((seg) =>
          seg.map((pt) => {
            const relX = (pt.x - minX) / span;
            const phase = (relX - u) * ripples * TWO_PI;
            const disp = amplitude * env * Math.sin(phase);
            return { x: pt.x + ux * disp, y: pt.y + uy * disp };
          }),
        );
      },
      {
        target: node,
        at: start,
        duration,
        ease: safeOpts.ease ?? 'linear',
        persist: true,
        advance: safeOpts.advance !== undefined ? safeOpts.advance : safeOpts.at === undefined,
        sfx,
        label: safeOpts.label ?? `applyWave_${node.id}`,
      },
    );
    return timeline;
  }

  timeline.action(
    (p) => {
      const u = clamp(p, 0, 1);
      const env = thereAndBack(u);
      const disp = amplitude * env * Math.sin(u * ripples * TWO_PI);
      node.x += ux * disp;
      node.y += uy * disp;
    },
    {
      target: node,
      at: start,
      duration,
      ease: safeOpts.ease ?? 'linear',
      persist: true,
      advance: safeOpts.advance !== undefined ? safeOpts.advance : safeOpts.at === undefined,
      sfx,
      label: safeOpts.label ?? `applyWave_${node.id}`,
    },
  );
  return timeline;
}

// ============================================================================
// Creation / Destruction Animations
// ============================================================================

export function create(timeline, node, opts = {}) {
  assertTimeline(timeline, 'create');
  assertNode(node, 'create');
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const duration = resolveDuration(safeOpts, 0.85);
  const start = resolveStartTime(timeline, safeOpts);
  const ease = safeOpts.ease ?? 'power3.inOut';
  const sfx = resolveSfx(safeOpts, 'penSweep');
  const shouldAdvance = safeOpts.advance !== undefined ? safeOpts.advance : safeOpts.at === undefined;

  timeline.registerTarget(node);
  const canSetInit = safeOpts.hideBeforeStart !== false && !hasEarlierOpForTarget(timeline, node, start);

  if (typeof node.drawProgress === 'number') {
    const targetOp = safeOpts.targetOpacity ?? (node.opacity > 0.001 ? node.opacity : 1);
    if (canSetInit) {
      node.drawProgress = 0;
      if (safeOpts.fade !== false) node.opacity = 0;
    }
    timeline.action(
      (p) => {
        const u = clamp(p, 0, 1);
        node.drawProgress = u;
        if (safeOpts.fade !== false) {
          node.opacity = u <= 1e-4 ? 0 : targetOp;
        }
      },
      { target: node, at: start, duration, ease, persist: true, advance: shouldAdvance, sfx, label: safeOpts.label ?? `create_${node.id}` },
    );
    return timeline;
  }

  if (typeof node.revealProgress === 'number') {
    const targetOp = safeOpts.targetOpacity ?? (node.opacity > 0.001 ? node.opacity : 1);
    if (safeOpts.revealMode) node.revealMode = safeOpts.revealMode;
    if (canSetInit) {
      node.revealProgress = 0;
      if (safeOpts.fade !== false) node.opacity = 0;
    }
    timeline.action(
      (p) => {
        const u = clamp(p, 0, 1);
        node.revealProgress = u;
        if (safeOpts.fade !== false) {
          node.opacity = u <= 1e-4 ? 0 : targetOp;
        }
      },
      { target: node, at: start, duration, ease, persist: true, advance: shouldAdvance, sfx, label: safeOpts.label ?? `create_${node.id}` },
    );
    return timeline;
  }

  const targetOp = safeOpts.targetOpacity ?? (node.opacity > 0.001 ? node.opacity : 1);
  if (canSetInit) node.opacity = 0;
  timeline.to(node, { opacity: targetOp }, {
    at: start,
    duration,
    ease,
    from: { opacity: 0 },
    advance: shouldAdvance,
    sfx,
    label: safeOpts.label ?? `create_${node.id}`,
  });
  return timeline;
}

export function uncreate(timeline, node, opts = {}) {
  assertTimeline(timeline, 'uncreate');
  assertNode(node, 'uncreate');
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const duration = resolveDuration(safeOpts, 0.75);
  const start = resolveStartTime(timeline, safeOpts);
  const ease = safeOpts.ease ?? 'power3.inOut';
  const sfx = resolveSfx(safeOpts, 'chalkErase');
  const shouldAdvance = safeOpts.advance !== undefined ? safeOpts.advance : safeOpts.at === undefined;

  timeline.registerTarget(node);

  if (typeof node.drawProgress === 'number') {
    timeline.action(
      (p) => {
        const u = 1 - clamp(p, 0, 1);
        node.drawProgress = u;
        if (safeOpts.hideAtEnd !== false && u <= 1e-4) {
          node.opacity = 0;
        }
      },
      { target: node, at: start, duration, ease, persist: true, advance: shouldAdvance, sfx, label: safeOpts.label ?? `uncreate_${node.id}` },
    );
    return timeline;
  }

  if (typeof node.revealProgress === 'number') {
    timeline.action(
      (p) => {
        const u = 1 - clamp(p, 0, 1);
        node.revealProgress = u;
        if (safeOpts.hideAtEnd !== false && u <= 1e-4) {
          node.opacity = 0;
        }
      },
      { target: node, at: start, duration, ease, persist: true, advance: shouldAdvance, sfx, label: safeOpts.label ?? `uncreate_${node.id}` },
    );
    return timeline;
  }

  timeline.to(node, { opacity: 0 }, {
    at: start,
    duration,
    ease,
    advance: shouldAdvance,
    sfx,
    label: safeOpts.label ?? `uncreate_${node.id}`,
  });
  return timeline;
}

export function drawBorderThenFill(timeline, pathNode, opts = {}) {
  assertTimeline(timeline, 'drawBorderThenFill');
  assertNode(pathNode, 'drawBorderThenFill');
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const duration = resolveDuration(safeOpts, 1.1);
  const start = resolveStartTime(timeline, safeOpts);
  const strokeRatio = clamp(assertFiniteNum(safeOpts.strokeRatio ?? 0.55, 'drawBorderThenFill', 'strokeRatio'), 0.1, 0.95);
  const targetFillOpacity = safeOpts.fillOpacity ?? (pathNode.fillOpacity > 0.001 ? pathNode.fillOpacity : 1);
  const targetOpacity = safeOpts.targetOpacity ?? (pathNode.opacity > 0.001 ? pathNode.opacity : 1);
  const sfx = resolveSfx(safeOpts, 'penSweep');

  timeline.registerTarget(pathNode);
  if (safeOpts.hideBeforeStart !== false && !hasEarlierOpForTarget(timeline, pathNode, start)) {
    if (typeof pathNode.drawProgress === 'number') pathNode.drawProgress = 0;
    if (typeof pathNode.fillOpacity === 'number') pathNode.fillOpacity = 0;
    pathNode.opacity = 0;
  }

  timeline.action(
    (p) => {
      const u = clamp(p, 0, 1);
      if (u <= 1e-4) {
        pathNode.opacity = 0;
        if (typeof pathNode.drawProgress === 'number') pathNode.drawProgress = 0;
        if (typeof pathNode.fillOpacity === 'number') pathNode.fillOpacity = 0;
        return;
      }
      pathNode.opacity = targetOpacity;
      if (u <= strokeRatio) {
        const sp = u / strokeRatio;
        if (typeof pathNode.drawProgress === 'number') pathNode.drawProgress = sp;
        if (typeof pathNode.fillOpacity === 'number') pathNode.fillOpacity = 0;
      } else {
        const fp = (u - strokeRatio) / (1 - strokeRatio);
        if (typeof pathNode.drawProgress === 'number') pathNode.drawProgress = 1;
        if (typeof pathNode.fillOpacity === 'number') pathNode.fillOpacity = lerp(0, targetFillOpacity, fp);
      }
    },
    {
      target: pathNode,
      at: start,
      duration,
      ease: safeOpts.ease ?? 'linear',
      persist: true,
      advance: safeOpts.advance !== undefined ? safeOpts.advance : safeOpts.at === undefined,
      sfx,
      label: safeOpts.label ?? `drawBorderThenFill_${pathNode.id}`,
    },
  );
  return timeline;
}

export function growFromCenter(timeline, node, opts = {}) {
  assertTimeline(timeline, 'growFromCenter');
  assertNode(node, 'growFromCenter');
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const duration = resolveDuration(safeOpts, 0.65);
  const start = resolveStartTime(timeline, safeOpts);
  const targetSx = safeOpts.targetScaleX ?? (Math.abs(node.scaleX) > 1e-6 ? node.scaleX : 1);
  const targetSy = safeOpts.targetScaleY ?? (Math.abs(node.scaleY) > 1e-6 ? node.scaleY : 1);
  const targetOp = safeOpts.targetOpacity ?? (node.opacity > 0.001 ? node.opacity : 1);
  const sfx = resolveSfx(safeOpts, 'pop');

  timeline.registerTarget(node);
  if (safeOpts.hideBeforeStart !== false && !hasEarlierOpForTarget(timeline, node, start)) {
    node.scaleX = 0;
    node.scaleY = 0;
    if (safeOpts.fade !== false) node.opacity = 0;
  }

  const props = { scaleX: targetSx, scaleY: targetSy };
  const from = { scaleX: 0, scaleY: 0 };
  if (safeOpts.fade !== false) {
    props.opacity = targetOp;
    from.opacity = 0;
  }
  timeline.to(node, props, {
    at: start,
    duration,
    ease: safeOpts.ease ?? 'back.out',
    from,
    advance: safeOpts.advance !== undefined ? safeOpts.advance : safeOpts.at === undefined,
    sfx,
    label: safeOpts.label ?? `growFromCenter_${node.id}`,
  });
  return timeline;
}

export function growFromPoint(timeline, node, point, opts = {}) {
  assertTimeline(timeline, 'growFromPoint');
  assertNode(node, 'growFromPoint');
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const rawOrigin = resolveTargetCenter(point, 'growFromPoint');
  const origin = point instanceof Node
    ? worldPointToParentLocal(node.parent, rawOrigin.x, rawOrigin.y)
    : rawOrigin;
  const duration = resolveDuration(safeOpts, 0.7);
  const start = resolveStartTime(timeline, safeOpts);
  const targetX = node.x;
  const targetY = node.y;
  const targetSx = safeOpts.targetScaleX ?? (Math.abs(node.scaleX) > 1e-6 ? node.scaleX : 1);
  const targetSy = safeOpts.targetScaleY ?? (Math.abs(node.scaleY) > 1e-6 ? node.scaleY : 1);
  const targetOp = safeOpts.targetOpacity ?? (node.opacity > 0.001 ? node.opacity : 1);
  const sfx = resolveSfx(safeOpts, 'pop');

  timeline.registerTarget(node);
  if (safeOpts.hideBeforeStart !== false && !hasEarlierOpForTarget(timeline, node, start)) {
    node.x = origin.x;
    node.y = origin.y;
    node.scaleX = 0;
    node.scaleY = 0;
    if (safeOpts.fade !== false) node.opacity = 0;
  }

  timeline.action(
    (p) => {
      node.x = lerp(origin.x, targetX, p);
      node.y = lerp(origin.y, targetY, p);
      node.scaleX = lerp(0, targetSx, p);
      node.scaleY = lerp(0, targetSy, p);
      if (safeOpts.fade !== false) {
        node.opacity = lerp(0, targetOp, clamp(p * 1.5, 0, 1));
      }
    },
    {
      target: node,
      at: start,
      duration,
      ease: safeOpts.ease ?? 'power3.out',
      persist: true,
      advance: safeOpts.advance !== undefined ? safeOpts.advance : safeOpts.at === undefined,
      sfx,
      label: safeOpts.label ?? `growFromPoint_${node.id}`,
    },
  );
  return timeline;
}

export function growFromEdge(timeline, node, edge = 'bottom', opts = {}) {
  assertTimeline(timeline, 'growFromEdge');
  assertNode(node, 'growFromEdge');
  const norm = typeof edge === 'string' ? edge.toLowerCase() : '';
  const map = { left: 'left', right: 'right', top: 'top', up: 'top', bottom: 'bottom', down: 'bottom' };
  const dir = map[norm];
  if (!dir) {
    throw new RangeError(`growFromEdge edge must be 'left', 'right', 'top', or 'bottom', got "${edge}"`);
  }
  const lb = node.getLocalBounds();
  const m = node.getLocalMatrix();
  const corners = [
    transformPoint(m, lb.x, lb.y),
    transformPoint(m, lb.x + lb.width, lb.y),
    transformPoint(m, lb.x + lb.width, lb.y + lb.height),
    transformPoint(m, lb.x, lb.y + lb.height),
  ];
  const minX = Math.min(...corners.map((c) => c.x));
  const maxX = Math.max(...corners.map((c) => c.x));
  const minY = Math.min(...corners.map((c) => c.y));
  const maxY = Math.max(...corners.map((c) => c.y));
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  let px = cx;
  let py = cy;
  if (dir === 'left') px = minX;
  else if (dir === 'right') px = maxX;
  else if (dir === 'top') py = minY;
  else if (dir === 'bottom') py = maxY;

  return growFromPoint(timeline, node, { x: px, y: py }, {
    sfx: opts?.sfx !== undefined ? opts.sfx : 'whoosh',
    ...opts,
  });
}

export function growArrow(timeline, arrowNode, opts = {}) {
  assertTimeline(timeline, 'growArrow');
  assertNode(arrowNode, 'growArrow');
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const duration = resolveDuration(safeOpts, 0.65);
  const start = resolveStartTime(timeline, safeOpts);
  const sfx = resolveSfx(safeOpts, 'whoosh');
  const targetOp = safeOpts.targetOpacity ?? (arrowNode.opacity > 0.001 ? arrowNode.opacity : 1);

  timeline.registerTarget(arrowNode);
  if (typeof arrowNode.drawProgress === 'number') {
    if (safeOpts.hideBeforeStart !== false && !hasEarlierOpForTarget(timeline, arrowNode, start)) {
      arrowNode.drawProgress = 0;
      if (safeOpts.fade !== false) arrowNode.opacity = 0;
    }
    timeline.action(
      (p) => {
        const u = clamp(p, 0, 1);
        arrowNode.drawProgress = u;
        if (safeOpts.fade !== false) {
          arrowNode.opacity = u <= 1e-4 ? 0 : targetOp;
        }
      },
      {
        target: arrowNode,
        at: start,
        duration,
        ease: safeOpts.ease ?? 'power3.out',
        persist: true,
        advance: safeOpts.advance !== undefined ? safeOpts.advance : safeOpts.at === undefined,
        sfx,
        label: safeOpts.label ?? `growArrow_${arrowNode.id}`,
      },
    );
    return timeline;
  }

  return growFromEdge(timeline, arrowNode, 'left', { ...safeOpts, duration, at: start, sfx });
}

export function spinInFromNothing(timeline, node, opts = {}) {
  assertTimeline(timeline, 'spinInFromNothing');
  assertNode(node, 'spinInFromNothing');
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const duration = resolveDuration(safeOpts, 0.75);
  const start = resolveStartTime(timeline, safeOpts);
  const angle = assertFiniteNum(safeOpts.angle ?? Math.PI * 0.5, 'spinInFromNothing', 'angle');
  const targetSx = safeOpts.targetScaleX ?? (Math.abs(node.scaleX) > 1e-6 ? node.scaleX : 1);
  const targetSy = safeOpts.targetScaleY ?? (Math.abs(node.scaleY) > 1e-6 ? node.scaleY : 1);
  const targetRot = node.rotation;
  const targetOp = safeOpts.targetOpacity ?? (node.opacity > 0.001 ? node.opacity : 1);
  const sfx = resolveSfx(safeOpts, 'whoosh');

  timeline.registerTarget(node);
  if (safeOpts.hideBeforeStart !== false && !hasEarlierOpForTarget(timeline, node, start)) {
    node.scaleX = 0;
    node.scaleY = 0;
    node.rotation = targetRot - angle;
    node.opacity = 0;
  }

  timeline.to(
    node,
    { scaleX: targetSx, scaleY: targetSy, rotation: targetRot, opacity: targetOp },
    {
      at: start,
      duration,
      ease: safeOpts.ease ?? 'power3.out',
      from: { scaleX: 0, scaleY: 0, rotation: targetRot - angle, opacity: 0 },
      advance: safeOpts.advance !== undefined ? safeOpts.advance : safeOpts.at === undefined,
      sfx,
      label: safeOpts.label ?? `spinInFromNothing_${node.id}`,
    },
  );
  return timeline;
}

export function spiralIn(timeline, nodesOrGroup, opts = {}) {
  assertTimeline(timeline, 'spiralIn');
  const nodes = Array.isArray(nodesOrGroup)
    ? [...nodesOrGroup]
    : (nodesOrGroup instanceof Node && Array.isArray(nodesOrGroup.children) ? [...nodesOrGroup.children] : null);
  if (!nodes) {
    throw new TypeError('spiralIn requires an Array of Nodes or a Group');
  }
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const duration = resolveDuration(safeOpts, 1.0);
  const start = resolveStartTime(timeline, safeOpts);
  const radius = assertFiniteNum(safeOpts.radius ?? 260, 'spiralIn', 'radius');
  const rotations = assertFiniteNum(safeOpts.rotations ?? 0.5, 'spiralIn', 'rotations');
  const sfx = resolveSfx(safeOpts, 'whoosh');
  const shouldAdvance = safeOpts.advance !== undefined ? safeOpts.advance : safeOpts.at === undefined;

  if (nodes.length === 0) return timeline;

  const specs = nodes.map((n, idx) => {
    assertNode(n, 'spiralIn', `nodes[${idx}]`);
    timeline.registerTarget(n);
    const targetX = n.x;
    const targetY = n.y;
    const targetSx = Math.abs(n.scaleX) > 1e-6 ? n.scaleX : 1;
    const targetSy = Math.abs(n.scaleY) > 1e-6 ? n.scaleY : 1;
    const targetOp = n.opacity > 0.001 ? n.opacity : 1;
    const baseAngle = (idx / Math.max(1, nodes.length)) * TWO_PI;
    if (safeOpts.hideBeforeStart !== false && !hasEarlierOpForTarget(timeline, n, start)) {
      n.x = targetX + Math.cos(baseAngle) * radius;
      n.y = targetY + Math.sin(baseAngle) * radius;
      n.scaleX = 0;
      n.scaleY = 0;
      n.opacity = 0;
    }
    return { node: n, targetX, targetY, targetSx, targetSy, targetOp, baseAngle };
  });

  timeline.action(
    (p) => {
      const u = clamp(p, 0, 1);
      const r = radius * (1 - u);
      const spin = rotations * TWO_PI * (1 - u);
      for (const s of specs) {
        const a = s.baseAngle + spin;
        s.node.x = s.targetX + Math.cos(a) * r;
        s.node.y = s.targetY + Math.sin(a) * r;
        s.node.scaleX = lerp(0, s.targetSx, u);
        s.node.scaleY = lerp(0, s.targetSy, u);
        s.node.opacity = lerp(0, s.targetOp, clamp(u * 1.5, 0, 1));
      }
    },
    {
      at: start,
      duration,
      ease: safeOpts.ease ?? 'power3.out',
      persist: true,
      advance: shouldAdvance,
      sfx,
      meta: { targets: nodes },
      label: safeOpts.label ?? 'spiralIn',
    },
  );
  return timeline;
}

export function shrinkToCenter(timeline, node, opts = {}) {
  assertTimeline(timeline, 'shrinkToCenter');
  assertNode(node, 'shrinkToCenter');
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const duration = resolveDuration(safeOpts, 0.55);
  const start = resolveStartTime(timeline, safeOpts);
  const sfx = resolveSfx(safeOpts, 'sweepDown');

  timeline.registerTarget(node);
  timeline.to(
    node,
    { scaleX: 0, scaleY: 0, opacity: 0 },
    {
      at: start,
      duration,
      ease: safeOpts.ease ?? 'power3.in',
      advance: safeOpts.advance !== undefined ? safeOpts.advance : safeOpts.at === undefined,
      sfx,
      label: safeOpts.label ?? `shrinkToCenter_${node.id}`,
    },
  );
  return timeline;
}

export function addTextLetterByLetter(timeline, textNode, opts = {}) {
  assertTimeline(timeline, 'addTextLetterByLetter');
  assertNode(textNode, 'addTextLetterByLetter', 'textNode');
  if (typeof textNode.text !== 'string') {
    throw new TypeError('addTextLetterByLetter requires a text node with a string "text" property');
  }
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const fullText = textNode.text.normalize('NFC');
  const graphemes = Array.from(GRAPHEME_SEGMENTER.segment(fullText), (s) => s.segment);
  const timePerChar = safeOpts.timePerChar ?? 0.04;
  if (typeof timePerChar !== 'number' || !Number.isFinite(timePerChar) || timePerChar <= 0) {
    throw new RangeError(`addTextLetterByLetter timePerChar must be > 0, got ${timePerChar}`);
  }
  const duration = safeOpts.duration !== undefined
    ? resolveDuration(safeOpts)
    : Math.max(0.25, graphemes.length * timePerChar);
  const start = resolveStartTime(timeline, safeOpts);
  const sfx = resolveSfx(safeOpts, 'typewriter');

  timeline.registerTarget(textNode);
  if (safeOpts.hideBeforeStart !== false && !hasEarlierOpForTarget(timeline, textNode, start)) {
    textNode.text = '';
    if (typeof textNode.invalidateBounds === 'function') textNode.invalidateBounds();
  }

  timeline.action(
    (p) => {
      const u = clamp(p, 0, 1);
      const count = u >= 1 - 1e-6 ? graphemes.length : Math.floor(u * graphemes.length);
      const next = count >= graphemes.length ? fullText : graphemes.slice(0, count).join('');
      if (textNode.text !== next) {
        textNode.text = next;
        if (typeof textNode.invalidateBounds === 'function') textNode.invalidateBounds();
      }
    },
    {
      target: textNode,
      at: start,
      duration,
      ease: safeOpts.ease ?? 'linear',
      persist: true,
      advance: safeOpts.advance !== undefined ? safeOpts.advance : safeOpts.at === undefined,
      sfx,
      label: safeOpts.label ?? `letterByLetter_${textNode.id}`,
    },
  );
  return timeline;
}

export function showIncreasingSubsets(timeline, groupOrNodes, opts = {}) {
  assertTimeline(timeline, 'showIncreasingSubsets');
  const nodes = Array.isArray(groupOrNodes)
    ? [...groupOrNodes]
    : (groupOrNodes instanceof Node && Array.isArray(groupOrNodes.children) ? [...groupOrNodes.children] : null);
  if (!nodes) {
    throw new TypeError('showIncreasingSubsets requires an Array of Nodes or a Group');
  }
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const duration = resolveDuration(safeOpts, 1.0);
  const start = resolveStartTime(timeline, safeOpts);
  const sfx = resolveSfx(safeOpts, 'tick');
  const shouldAdvance = safeOpts.advance !== undefined ? safeOpts.advance : safeOpts.at === undefined;

  if (nodes.length === 0) return timeline;

  const targetOps = nodes.map((n, idx) => {
    assertNode(n, 'showIncreasingSubsets', `nodes[${idx}]`);
    timeline.registerTarget(n);
    const op = n.opacity > 0.001 ? n.opacity : 1;
    if (safeOpts.hideBeforeStart !== false && !hasEarlierOpForTarget(timeline, n, start)) {
      n.opacity = 0;
    }
    return op;
  });

  timeline.action(
    (p) => {
      const u = clamp(p, 0, 1);
      const visibleCount = u >= 1 - 1e-6 ? nodes.length : Math.floor(u * nodes.length);
      for (let i = 0; i < nodes.length; i++) {
        nodes[i].opacity = i < visibleCount ? targetOps[i] : 0;
      }
    },
    {
      at: start,
      duration,
      ease: safeOpts.ease ?? 'linear',
      persist: true,
      advance: shouldAdvance,
      sfx,
      meta: { targets: nodes },
      label: safeOpts.label ?? 'showIncreasingSubsets',
    },
  );
  return timeline;
}

// ============================================================================
// Transforms & Homotopy
// ============================================================================

export function replacementTransform(timeline, sourceNode, targetNode, opts = {}) {
  assertTimeline(timeline, 'replacementTransform');
  assertNode(sourceNode, 'replacementTransform', 'sourceNode');
  assertNode(targetNode, 'replacementTransform', 'targetNode');
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const duration = resolveDuration(safeOpts, 0.85);
  const start = resolveStartTime(timeline, safeOpts);
  const pathArc = assertFiniteNum(safeOpts.pathArc ?? 0, 'replacementTransform', 'pathArc');
  const sfx = resolveSfx(safeOpts, 'whoosh');
  const shouldAdvance = safeOpts.advance !== undefined ? safeOpts.advance : safeOpts.at === undefined;

  timeline.registerTarget(sourceNode);
  timeline.registerTarget(targetNode);

  const fallbackSrcOp = sourceNode.opacity > 0.001 ? sourceNode.opacity : 1;
  const fallbackDstOp = safeOpts.targetOpacity ?? (targetNode.opacity > 0.001 ? targetNode.opacity : 1);

  if (safeOpts.hideTargetBeforeStart !== false && !hasEarlierOpForTarget(timeline, targetNode, start)) {
    targetNode.opacity = 0;
  }

  if (sourceNode instanceof VectorPath && targetNode instanceof VectorPath) {
    const mode = safeOpts.mode ?? 'segments';
    const [alignedA, alignedB] = mode === 'flubber'
      ? alignContours(sourceNode, targetNode, safeOpts)
      : alignPaths(sourceNode, targetNode);

    const segsA = alignedA.segments;
    const segsB = alignedB.segments;

    timeline.action(
      (p) => {
        const u = clamp(p, 0, 1);
        const dstOp = safeOpts.targetOpacity !== undefined
          ? safeOpts.targetOpacity
          : (targetNode.opacity > 0.001 ? targetNode.opacity : fallbackDstOp);
        if (u >= 1 - 1e-6) {
          sourceNode.opacity = 0;
          targetNode.opacity = dstOp;
          return;
        }
        const srcX = sourceNode.x;
        const srcY = sourceNode.y;
        const srcSx = sourceNode.scaleX;
        const srcSy = sourceNode.scaleY;
        const srcRot = sourceNode.rotation;
        const srcOp = sourceNode.opacity > 0.001 ? sourceNode.opacity : fallbackSrcOp;

        const dstX = targetNode.x;
        const dstY = targetNode.y;
        const dstSx = targetNode.scaleX;
        const dstSy = targetNode.scaleY;
        const dstRot = targetNode.rotation;

        const pos = evalChordArc(srcX, srcY, dstX, dstY, u, pathArc);
        sourceNode.x = pos.x;
        sourceNode.y = pos.y;
        sourceNode.scaleX = lerp(srcSx, dstSx, u);
        sourceNode.scaleY = lerp(srcSy, dstSy, u);
        sourceNode.rotation = lerp(srcRot, dstRot, u);
        sourceNode.opacity = lerp(srcOp, dstOp, u);
        targetNode.opacity = 0;

        const outSegs = new Array(segsA.length);
        for (let i = 0; i < segsA.length; i++) {
          const a = segsA[i];
          const b = segsB[i];
          outSegs[i] = [
            { x: lerp(a[0].x, b[0].x, u), y: lerp(a[0].y, b[0].y, u) },
            { x: lerp(a[1].x, b[1].x, u), y: lerp(a[1].y, b[1].y, u) },
            { x: lerp(a[2].x, b[2].x, u), y: lerp(a[2].y, b[2].y, u) },
            { x: lerp(a[3].x, b[3].x, u), y: lerp(a[3].y, b[3].y, u) },
          ];
        }
        sourceNode.segments = outSegs;
        sourceNode.subpathBreaks = u >= 0.5 ? [...alignedB.subpathBreaks] : [...alignedA.subpathBreaks];
        sourceNode.closedSubpaths = u >= 0.5 ? [...alignedB.closedSubpaths] : [...alignedA.closedSubpaths];
        sourceNode.stroke = alignedA.stroke && alignedB.stroke
          ? blendColor(alignedA.stroke, alignedB.stroke, u)
          : (alignedB.stroke ?? alignedA.stroke);
        sourceNode.fill = alignedA.fill && alignedB.fill
          ? blendColor(alignedA.fill, alignedB.fill, u)
          : (alignedB.fill ?? alignedA.fill);
        sourceNode.strokeWidth = lerp(alignedA.strokeWidth, alignedB.strokeWidth, u);
        sourceNode.fillOpacity = lerp(alignedA.fillOpacity, alignedB.fillOpacity, u);
        sourceNode.strokeOpacity = lerp(alignedA.strokeOpacity ?? 1, alignedB.strokeOpacity ?? 1, u);
      },
      {
        at: start,
        duration,
        ease: safeOpts.ease ?? 'power3.inOut',
        persist: true,
        advance: shouldAdvance,
        sfx,
        meta: { targets: [sourceNode, targetNode] },
        label: safeOpts.label ?? `replacementTransform_${sourceNode.id}`,
      },
    );
    return timeline;
  }

  return fadeTransform(timeline, sourceNode, targetNode, { ...safeOpts, duration, at: start, sfx });
}

export function transformFromCopy(timeline, sourceNode, targetNode, opts = {}) {
  assertTimeline(timeline, 'transformFromCopy');
  assertNode(sourceNode, 'transformFromCopy', 'sourceNode');
  assertNode(targetNode, 'transformFromCopy', 'targetNode');
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const start = resolveStartTime(timeline, safeOpts);

  let copy;
  if (typeof sourceNode.clone === 'function') {
    copy = sourceNode.clone({ opacity: 0, visible: false });
  } else if (typeof sourceNode.copy === 'function') {
    copy = sourceNode.copy();
    copy.opacity = 0;
    copy.visible = false;
  } else {
    throw new TypeError(`transformFromCopy requires sourceNode to implement clone() or copy(), got ${sourceNode.type}`);
  }
  copy.meta = { ...(copy.meta || {}), allowOverlap: true };
  if (!safeOpts.stage && !safeOpts.parent && sourceNode.parent && sourceNode.parent === targetNode.parent && typeof sourceNode.parent.add === 'function') {
    sourceNode.parent.add(copy);
  } else {
    mountOverlayNode(copy, sourceNode, safeOpts);
  }
  timeline.registerTarget(copy);
  timeline.registerTarget(targetNode);

  const duration = resolveDuration(safeOpts, 0.85);
  const pathArc = assertFiniteNum(safeOpts.pathArc ?? 0, 'transformFromCopy', 'pathArc');
  const sfx = resolveSfx(safeOpts, 'whoosh');
  const shouldAdvance = safeOpts.advance !== undefined ? safeOpts.advance : safeOpts.at === undefined;
  const dstOp = safeOpts.targetOpacity ?? (targetNode.opacity > 0.001 ? targetNode.opacity : 1);

  if (safeOpts.hideTargetBeforeStart !== false && !hasEarlierOpForTarget(timeline, targetNode, start)) {
    targetNode.opacity = 0;
  }

  const [alignedA, alignedB] = sourceNode instanceof VectorPath && targetNode instanceof VectorPath
    ? alignPaths(sourceNode, targetNode)
    : [null, null];

  const srcOp = sourceNode.opacity > 0.001 ? sourceNode.opacity : 1;

  timeline.action(
    (p) => {
      const u = clamp(p, 0, 1);
      if (u <= 1e-6) {
        copy.visible = false;
        copy.opacity = 0;
        targetNode.opacity = 0;
        return;
      }
      if (u >= 1 - 1e-6) {
        copy.visible = false;
        copy.opacity = 0;
        targetNode.opacity = dstOp;
        return;
      }
      copy.visible = true;
      const srcWorld = sourceNode.getWorldPosition();
      const dstWorld = targetNode.getWorldPosition();
      const srcLocal = worldPointToParentLocal(copy.parent, srcWorld.x, srcWorld.y);
      const dstLocal = worldPointToParentLocal(copy.parent, dstWorld.x, dstWorld.y);
      const pos = evalChordArc(srcLocal.x, srcLocal.y, dstLocal.x, dstLocal.y, u, pathArc);
      copy.x = pos.x;
      copy.y = pos.y;
      copy.scaleX = lerp(sourceNode.scaleX, targetNode.scaleX, u);
      copy.scaleY = lerp(sourceNode.scaleY, targetNode.scaleY, u);
      copy.rotation = lerp(sourceNode.rotation, targetNode.rotation, u);
      copy.opacity = lerp(srcOp, dstOp, u);
      targetNode.opacity = 0;

      if (alignedA && alignedB) {
        copy.segments = alignedA.segments.map((a, i) => {
          const b = alignedB.segments[i];
          return [
            { x: lerp(a[0].x, b[0].x, u), y: lerp(a[0].y, b[0].y, u) },
            { x: lerp(a[1].x, b[1].x, u), y: lerp(a[1].y, b[1].y, u) },
            { x: lerp(a[2].x, b[2].x, u), y: lerp(a[2].y, b[2].y, u) },
            { x: lerp(a[3].x, b[3].x, u), y: lerp(a[3].y, b[3].y, u) },
          ];
        });
        copy.subpathBreaks = u >= 0.5 ? [...alignedB.subpathBreaks] : [...alignedA.subpathBreaks];
        copy.closedSubpaths = u >= 0.5 ? [...alignedB.closedSubpaths] : [...alignedA.closedSubpaths];
        copy.stroke = alignedA.stroke && alignedB.stroke
          ? blendColor(alignedA.stroke, alignedB.stroke, u)
          : (alignedB.stroke ?? alignedA.stroke);
        copy.fill = alignedA.fill && alignedB.fill
          ? blendColor(alignedA.fill, alignedB.fill, u)
          : (alignedB.fill ?? alignedA.fill);
        copy.strokeWidth = lerp(alignedA.strokeWidth, alignedB.strokeWidth, u);
        copy.fillOpacity = lerp(alignedA.fillOpacity, alignedB.fillOpacity, u);
        copy.strokeOpacity = lerp(alignedA.strokeOpacity ?? 1, alignedB.strokeOpacity ?? 1, u);
      }
    },
    {
      at: start,
      duration,
      ease: safeOpts.ease ?? 'power3.inOut',
      persist: true,
      advance: shouldAdvance,
      sfx,
      meta: { targets: [copy, targetNode] },
      label: safeOpts.label ?? `transformFromCopy_${sourceNode.id}`,
    },
  );

  return { copy, timeline };
}

export function fadeTransform(timeline, sourceNode, targetNode, opts = {}) {
  assertTimeline(timeline, 'fadeTransform');
  assertNode(sourceNode, 'fadeTransform', 'sourceNode');
  assertNode(targetNode, 'fadeTransform', 'targetNode');
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const duration = resolveDuration(safeOpts, 0.75);
  const start = resolveStartTime(timeline, safeOpts);
  const pathArc = assertFiniteNum(safeOpts.pathArc ?? 0, 'fadeTransform', 'pathArc');
  const sfx = resolveSfx(safeOpts, 'whoosh');
  const shouldAdvance = safeOpts.advance !== undefined ? safeOpts.advance : safeOpts.at === undefined;

  timeline.registerTarget(sourceNode);
  timeline.registerTarget(targetNode);

  const fallbackSrcOp = sourceNode.opacity > 0.001 ? sourceNode.opacity : 1;
  const fallbackDstOp = safeOpts.targetOpacity ?? (targetNode.opacity > 0.001 ? targetNode.opacity : 1);

  if (safeOpts.hideTargetBeforeStart !== false && !hasEarlierOpForTarget(timeline, targetNode, start)) {
    targetNode.opacity = 0;
  }

  timeline.action(
    (p) => {
      const u = clamp(p, 0, 1);
      const srcX = sourceNode.x;
      const srcY = sourceNode.y;
      const srcSx = sourceNode.scaleX;
      const srcSy = sourceNode.scaleY;
      const srcRot = sourceNode.rotation;
      const srcOp = sourceNode.opacity > 0.001 ? sourceNode.opacity : fallbackSrcOp;

      const dstX = targetNode.x;
      const dstY = targetNode.y;
      const dstSx = targetNode.scaleX;
      const dstSy = targetNode.scaleY;
      const dstRot = targetNode.rotation;
      const dstOp = safeOpts.targetOpacity !== undefined
        ? safeOpts.targetOpacity
        : (targetNode.opacity > 0.001 ? targetNode.opacity : fallbackDstOp);

      const pos = evalChordArc(srcX, srcY, dstX, dstY, u, pathArc);
      sourceNode.x = pos.x;
      sourceNode.y = pos.y;
      sourceNode.scaleX = lerp(srcSx, dstSx, u);
      sourceNode.scaleY = lerp(srcSy, dstSy, u);
      sourceNode.rotation = lerp(srcRot, dstRot, u);
      sourceNode.opacity = lerp(srcOp, 0, u);

      targetNode.x = pos.x;
      targetNode.y = pos.y;
      targetNode.scaleX = lerp(srcSx, dstSx, u);
      targetNode.scaleY = lerp(srcSy, dstSy, u);
      targetNode.rotation = lerp(srcRot, dstRot, u);
      targetNode.opacity = lerp(0, dstOp, u);
    },
    {
      at: start,
      duration,
      ease: safeOpts.ease ?? 'power3.inOut',
      persist: true,
      advance: shouldAdvance,
      sfx,
      meta: { targets: [sourceNode, targetNode] },
      label: safeOpts.label ?? `fadeTransform_${sourceNode.id}`,
    },
  );
  return timeline;
}

function extractSubpaths(vp) {
  const segs = vp.segments || [];
  if (segs.length === 0) return [];
  const breaks = vp.subpathBreaks && vp.subpathBreaks.length > 0 ? vp.subpathBreaks : [0];
  const closedList = vp.closedSubpaths || [];
  const out = [];

  for (let s = 0; s < breaks.length; s++) {
    const startIdx = breaks[s];
    const endIdx = s + 1 < breaks.length ? breaks[s + 1] : segs.length;
    if (endIdx <= startIdx) continue;
    const subSegs = segs.slice(startIdx, endIdx).map((seg) => seg.map((pt) => ({ x: pt.x, y: pt.y })));
    const closed = Boolean(closedList[s]);

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let len = 0;
    for (const seg of subSegs) {
      const b = cubicBounds(seg);
      if (b.minX < minX) minX = b.minX;
      if (b.minY < minY) minY = b.minY;
      if (b.maxX > maxX) maxX = b.maxX;
      if (b.maxY > maxY) maxY = b.maxY;
      len += cubicLength(seg, 12);
    }
    const width = Math.max(1e-6, maxX - minX);
    const height = Math.max(1e-6, maxY - minY);
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;

    const subPath = new VectorPath({
      segments: subSegs,
      subpathBreaks: [0],
      closedSubpaths: [closed],
      stroke: vp.stroke,
      fill: vp.fill,
      strokeWidth: vp.strokeWidth,
      fillOpacity: vp.fillOpacity,
      strokeOpacity: vp.strokeOpacity ?? 1,
    });

    // Normalized 8-point shape descriptor for topology/shape similarity
    const signature = [];
    for (let k = 0; k < 8; k++) {
      const pt = subPath.getPointAt(k / 7);
      signature.push({
        x: (pt.x - cx) / width,
        y: (pt.y - cy) / height,
      });
    }

    out.push({
      index: s,
      path: subPath,
      closed,
      segCount: subSegs.length,
      length: len,
      width,
      height,
      aspectRatio: width / height,
      centroid: { x: cx, y: cy },
      signature,
    });
  }
  return out;
}

function subpathDistanceCost(a, b) {
  let cost = 0;
  if (a.closed !== b.closed) cost += 25;
  cost += Math.abs(Math.log(Math.max(1e-4, a.aspectRatio) / Math.max(1e-4, b.aspectRatio))) * 4;
  cost += Math.abs(a.segCount - b.segCount) * 0.8;
  let sigErr = 0;
  for (let i = 0; i < a.signature.length; i++) {
    sigErr += Math.hypot(a.signature[i].x - b.signature[i].x, a.signature[i].y - b.signature[i].y);
  }
  cost += (sigErr / a.signature.length) * 10;
  cost += Math.hypot(a.centroid.x - b.centroid.x, a.centroid.y - b.centroid.y) * 0.002;
  return cost;
}

function scaleSegsAboutPoint(segs, cx, cy, s) {
  return segs.map((seg) =>
    seg.map((pt) => ({
      x: cx + (pt.x - cx) * s,
      y: cy + (pt.y - cy) * s,
    })),
  );
}

/**
 * Match and morph topologically similar subpaths across two `VectorPath`s.
 */
export function transformMatchingShapes(timeline, sourcePath, targetPath, opts = {}) {
  assertTimeline(timeline, 'transformMatchingShapes');
  if (!(sourcePath instanceof VectorPath)) {
    throw new TypeError(`transformMatchingShapes sourcePath must be a VectorPath, got ${sourcePath?.type ?? typeof sourcePath}`);
  }
  if (!(targetPath instanceof VectorPath)) {
    throw new TypeError(`transformMatchingShapes targetPath must be a VectorPath, got ${targetPath?.type ?? typeof targetPath}`);
  }
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const duration = resolveDuration(safeOpts, 0.9);
  const start = resolveStartTime(timeline, safeOpts);
  const pathArc = assertFiniteNum(safeOpts.pathArc ?? 0, 'transformMatchingShapes', 'pathArc');
  const maxMatchCost = assertFiniteNum(safeOpts.maxMatchCost ?? 18, 'transformMatchingShapes', 'maxMatchCost');
  const sfx = resolveSfx(safeOpts, 'whoosh');
  const shouldAdvance = safeOpts.advance !== undefined ? safeOpts.advance : safeOpts.at === undefined;

  timeline.registerTarget(sourcePath);
  timeline.registerTarget(targetPath);

  const srcSubs = extractSubpaths(sourcePath);
  const dstSubs = extractSubpaths(targetPath);

  // Build deterministic candidate pairs sorted by ascending cost
  const candidates = [];
  for (const s of srcSubs) {
    for (const d of dstSubs) {
      const cost = subpathDistanceCost(s, d);
      if (cost <= maxMatchCost) {
        candidates.push({ s, d, cost });
      }
    }
  }
  candidates.sort((a, b) => (a.cost - b.cost) || (a.s.index - b.s.index) || (a.d.index - b.d.index));

  const usedSrc = new Set();
  const usedDst = new Set();
  const matchedPairs = [];

  for (const cand of candidates) {
    if (usedSrc.has(cand.s.index) || usedDst.has(cand.d.index)) continue;
    usedSrc.add(cand.s.index);
    usedDst.add(cand.d.index);
    const [aAligned, bAligned] = alignPaths(cand.s.path, cand.d.path);
    matchedPairs.push({
      srcIndex: cand.s.index,
      dstIndex: cand.d.index,
      cost: cand.cost,
      srcCentroid: cand.s.centroid,
      dstCentroid: cand.d.centroid,
      segsA: aAligned.segments,
      segsB: bAligned.segments,
      closedA: cand.s.closed,
      closedB: cand.d.closed,
    });
  }

  const unmatchedSource = srcSubs.filter((s) => !usedSrc.has(s.index));
  const unmatchedTarget = dstSubs.filter((d) => !usedDst.has(d.index));

  const fallbackSrcOp = sourcePath.opacity > 0.001 ? sourcePath.opacity : 1;
  const fallbackDstOp = safeOpts.targetOpacity ?? (targetPath.opacity > 0.001 ? targetPath.opacity : 1);

  if (safeOpts.hideTargetBeforeStart !== false && !hasEarlierOpForTarget(timeline, targetPath, start)) {
    targetPath.opacity = 0;
  }

  timeline.action(
    (p) => {
      const u = clamp(p, 0, 1);
      const dstOp = safeOpts.targetOpacity !== undefined
        ? safeOpts.targetOpacity
        : (targetPath.opacity > 0.001 ? targetPath.opacity : fallbackDstOp);
      if (u >= 1 - 1e-6) {
        sourcePath.opacity = 0;
        targetPath.opacity = dstOp;
        return;
      }

      const srcX = sourcePath.x;
      const srcY = sourcePath.y;
      const srcSx = sourcePath.scaleX;
      const srcSy = sourcePath.scaleY;
      const srcRot = sourcePath.rotation;
      const srcOp = sourcePath.opacity > 0.001 ? sourcePath.opacity : fallbackSrcOp;
      const srcStroke = sourcePath.stroke;
      const srcFill = sourcePath.fill;
      const srcStrokeW = sourcePath.strokeWidth;
      const srcFillOp = sourcePath.fillOpacity;
      const srcStrokeOp = sourcePath.strokeOpacity ?? 1;

      const dstX = targetPath.x;
      const dstY = targetPath.y;
      const dstSx = targetPath.scaleX;
      const dstSy = targetPath.scaleY;
      const dstRot = targetPath.rotation;
      const dstStroke = targetPath.stroke;
      const dstFill = targetPath.fill;
      const dstStrokeW = targetPath.strokeWidth;
      const dstFillOp = targetPath.fillOpacity;
      const dstStrokeOp = targetPath.strokeOpacity ?? 1;

      sourcePath.x = lerp(srcX, dstX, u);
      sourcePath.y = lerp(srcY, dstY, u);
      sourcePath.scaleX = lerp(srcSx, dstSx, u);
      sourcePath.scaleY = lerp(srcSy, dstSy, u);
      sourcePath.rotation = lerp(srcRot, dstRot, u);
      sourcePath.opacity = lerp(srcOp, dstOp, u);
      targetPath.opacity = 0;

      const outSegs = [];
      const outBreaks = [];
      const outClosed = [];

      for (const pair of matchedPairs) {
        outBreaks.push(outSegs.length);
        outClosed.push(u >= 0.5 ? pair.closedB : pair.closedA);
        const worldSrcCx = srcX + pair.srcCentroid.x;
        const worldSrcCy = srcY + pair.srcCentroid.y;
        const worldDstCx = dstX + pair.dstCentroid.x;
        const worldDstCy = dstY + pair.dstCentroid.y;
        const arcCenter = evalChordArc(worldSrcCx, worldSrcCy, worldDstCx, worldDstCy, u, pathArc);
        const linCx = lerp(worldSrcCx, worldDstCx, u);
        const linCy = lerp(worldSrcCy, worldDstCy, u);
        const arcDx = arcCenter.x - linCx;
        const arcDy = arcCenter.y - linCy;

        for (let i = 0; i < pair.segsA.length; i++) {
          const a = pair.segsA[i];
          const b = pair.segsB[i];
          outSegs.push([
            { x: lerp(a[0].x, b[0].x, u) + arcDx, y: lerp(a[0].y, b[0].y, u) + arcDy },
            { x: lerp(a[1].x, b[1].x, u) + arcDx, y: lerp(a[1].y, b[1].y, u) + arcDy },
            { x: lerp(a[2].x, b[2].x, u) + arcDx, y: lerp(a[2].y, b[2].y, u) + arcDy },
            { x: lerp(a[3].x, b[3].x, u) + arcDx, y: lerp(a[3].y, b[3].y, u) + arcDy },
          ]);
        }
      }

      // Unmatched source subpaths shrink out during first half
      if (u < 0.5) {
        const sOut = 1 - u * 2;
        for (const sub of unmatchedSource) {
          outBreaks.push(outSegs.length);
          outClosed.push(sub.closed);
          const scaled = scaleSegsAboutPoint(sub.path.segments, sub.centroid.x, sub.centroid.y, sOut);
          for (const seg of scaled) outSegs.push(seg);
        }
      }

      // Unmatched target subpaths grow in during second half
      if (u > 0.5) {
        const sIn = (u - 0.5) * 2;
        for (const sub of unmatchedTarget) {
          outBreaks.push(outSegs.length);
          outClosed.push(sub.closed);
          const scaled = scaleSegsAboutPoint(sub.path.segments, sub.centroid.x, sub.centroid.y, sIn);
          for (const seg of scaled) outSegs.push(seg);
        }
      }

      sourcePath.segments = outSegs;
      sourcePath.subpathBreaks = outBreaks;
      sourcePath.closedSubpaths = outClosed;
      sourcePath.stroke = srcStroke && dstStroke
        ? blendColor(srcStroke, dstStroke, u)
        : (dstStroke ?? srcStroke);
      sourcePath.fill = srcFill && dstFill
        ? blendColor(srcFill, dstFill, u)
        : (dstFill ?? srcFill);
      sourcePath.strokeWidth = lerp(srcStrokeW, dstStrokeW, u);
      sourcePath.fillOpacity = lerp(srcFillOp, dstFillOp, u);
      sourcePath.strokeOpacity = lerp(srcStrokeOp, dstStrokeOp, u);
    },
    {
      at: start,
      duration,
      ease: safeOpts.ease ?? 'power3.inOut',
      persist: true,
      advance: shouldAdvance,
      sfx,
      meta: { targets: [sourcePath, targetPath] },
      label: safeOpts.label ?? `transformMatchingShapes_${sourcePath.id}`,
    },
  );

  return {
    matchedPairs: matchedPairs.map((m) => ({ srcIndex: m.srcIndex, dstIndex: m.dstIndex, cost: m.cost })),
    unmatchedSource: unmatchedSource.map((s) => s.index),
    unmatchedTarget: unmatchedTarget.map((d) => d.index),
    timeline,
  };
}

export function swap(timeline, nodeA, nodeB, opts = {}) {
  assertTimeline(timeline, 'swap');
  assertNode(nodeA, 'swap', 'nodeA');
  assertNode(nodeB, 'swap', 'nodeB');
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const duration = resolveDuration(safeOpts, 0.75);
  const start = resolveStartTime(timeline, safeOpts);
  const pathArc = assertFiniteNum(safeOpts.pathArc ?? Math.PI * 0.5, 'swap', 'pathArc');
  const sfx = resolveSfx(safeOpts, 'whoosh');
  const shouldAdvance = safeOpts.advance !== undefined ? safeOpts.advance : safeOpts.at === undefined;

  timeline.registerTarget(nodeA);
  timeline.registerTarget(nodeB);

  timeline.action(
    (p) => {
      const u = clamp(p, 0, 1);
      const ax = nodeA.x;
      const ay = nodeA.y;
      const bx = nodeB.x;
      const by = nodeB.y;
      const pA = evalChordArc(ax, ay, bx, by, u, pathArc);
      const pB = evalChordArc(bx, by, ax, ay, u, pathArc);
      nodeA.x = pA.x;
      nodeA.y = pA.y;
      nodeB.x = pB.x;
      nodeB.y = pB.y;
    },
    {
      at: start,
      duration,
      ease: safeOpts.ease ?? 'power3.inOut',
      persist: true,
      advance: shouldAdvance,
      sfx,
      meta: { targets: [nodeA, nodeB] },
      label: safeOpts.label ?? `swap_${nodeA.id}_${nodeB.id}`,
    },
  );
  return timeline;
}

export function cyclicReplace(timeline, nodes, opts = {}) {
  assertTimeline(timeline, 'cyclicReplace');
  if (!Array.isArray(nodes)) {
    throw new TypeError(`cyclicReplace requires an Array of Nodes, got ${typeof nodes}`);
  }
  if (nodes.length < 2) {
    throw new RangeError(`cyclicReplace requires at least 2 nodes, got ${nodes.length}`);
  }
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const duration = resolveDuration(safeOpts, 0.8);
  const start = resolveStartTime(timeline, safeOpts);
  const pathArc = assertFiniteNum(safeOpts.pathArc ?? Math.PI * 0.35, 'cyclicReplace', 'pathArc');
  const sfx = resolveSfx(safeOpts, 'whoosh');
  const shouldAdvance = safeOpts.advance !== undefined ? safeOpts.advance : safeOpts.at === undefined;

  for (let idx = 0; idx < nodes.length; idx++) {
    assertNode(nodes[idx], 'cyclicReplace', `nodes[${idx}]`);
    timeline.registerTarget(nodes[idx]);
  }

  const n = nodes.length;
  timeline.action(
    (p) => {
      const u = clamp(p, 0, 1);
      const starts = nodes.map((node) => ({ x: node.x, y: node.y }));
      for (let i = 0; i < n; i++) {
        const from = starts[i];
        const to = starts[(i + 1) % n];
        const pos = evalChordArc(from.x, from.y, to.x, to.y, u, pathArc);
        nodes[i].x = pos.x;
        nodes[i].y = pos.y;
      }
    },
    {
      at: start,
      duration,
      ease: safeOpts.ease ?? 'power3.inOut',
      persist: true,
      advance: shouldAdvance,
      sfx,
      meta: { targets: nodes },
      label: safeOpts.label ?? 'cyclicReplace',
    },
  );
  return timeline;
}

export function restore(timeline, node, opts = {}) {
  assertTimeline(timeline, 'restore');
  assertNode(node, 'restore');
  const saved = typeof node.getSavedState === 'function' ? node.getSavedState() : node._savedState;
  if (!saved) {
    throw new Error(`restore() requires node "${node.id}" to have a saved state; call node.saveState() first`);
  }
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const duration = resolveDuration(safeOpts, 0.75);
  const start = resolveStartTime(timeline, safeOpts);
  const sfx = resolveSfx(safeOpts, 'whoosh');
  const shouldAdvance = safeOpts.advance !== undefined ? safeOpts.advance : safeOpts.at === undefined;

  const recursive = safeOpts.recursive !== false;
  const restoreEntries = [];
  const collectSaved = (n) => {
    const snap = typeof n.getSavedState === 'function' ? n.getSavedState() : n._savedState;
    if (snap) {
      timeline.registerTarget(n);
      restoreEntries.push({ node: n, savedClone: deepClone(snap) });
    }
    if (recursive && Array.isArray(n.children)) {
      for (const ch of n.children) {
        if (ch instanceof Node) collectSaved(ch);
      }
    }
  };
  collectSaved(node);

  const restoreSingleNode = (targetNode, savedClone, u) => {
    if (u >= 1 - 1e-6) {
      if (typeof targetNode._applyPropSnapshot === 'function') {
        targetNode._applyPropSnapshot(savedClone);
      } else {
        for (const [k, v] of Object.entries(savedClone)) {
          targetNode[k] = typeof v === 'object' && v !== null ? deepClone(v) : v;
        }
      }
      return;
    }
    let alignedSegsDone = false;
    for (const [k, targetVal] of Object.entries(savedClone)) {
      const curVal = targetNode[k];
      if (typeof targetVal === 'number' && typeof curVal === 'number') {
        targetNode[k] = lerp(curVal, targetVal, u);
      } else if (typeof targetVal === 'string' && typeof curVal === 'string') {
        if (parseCssColor(curVal) && parseCssColor(targetVal)) {
          targetNode[k] = blendColor(curVal, targetVal, u);
        } else if (u >= 0.5) {
          targetNode[k] = targetVal;
        }
      } else if (
        k === 'segments'
        && targetNode instanceof VectorPath
        && Array.isArray(curVal)
        && Array.isArray(targetVal)
        && curVal.length > 0
        && targetVal.length > 0
      ) {
        if (curVal.length === targetVal.length) {
          targetNode.segments = curVal.map((segA, idx) => {
            const segB = targetVal[idx];
            return [
              { x: lerp(segA[0].x, segB[0].x, u), y: lerp(segA[0].y, segB[0].y, u) },
              { x: lerp(segA[1].x, segB[1].x, u), y: lerp(segA[1].y, segB[1].y, u) },
              { x: lerp(segA[2].x, segB[2].x, u), y: lerp(segA[2].y, segB[2].y, u) },
              { x: lerp(segA[3].x, segB[3].x, u), y: lerp(segA[3].y, segB[3].y, u) },
            ];
          });
        } else {
          const savedPath = new VectorPath({
            segments: deepClone(targetVal),
            subpathBreaks: Array.isArray(savedClone.subpathBreaks) ? [...savedClone.subpathBreaks] : [0],
            closedSubpaths: Array.isArray(savedClone.closedSubpaths) ? [...savedClone.closedSubpaths] : [false],
          });
          const [alignedA, alignedB] = alignPaths(targetNode, savedPath);
          targetNode.segments = alignedA.segments.map((segA, idx) => {
            const segB = alignedB.segments[idx];
            return [
              { x: lerp(segA[0].x, segB[0].x, u), y: lerp(segA[0].y, segB[0].y, u) },
              { x: lerp(segA[1].x, segB[1].x, u), y: lerp(segA[1].y, segB[1].y, u) },
              { x: lerp(segA[2].x, segB[2].x, u), y: lerp(segA[2].y, segB[2].y, u) },
              { x: lerp(segA[3].x, segB[3].x, u), y: lerp(segA[3].y, segB[3].y, u) },
            ];
          });
          targetNode.subpathBreaks = [...(u >= 0.5 ? alignedB.subpathBreaks : alignedA.subpathBreaks)];
          targetNode.closedSubpaths = [...(u >= 0.5 ? alignedB.closedSubpaths : alignedA.closedSubpaths)];
          alignedSegsDone = true;
        }
      } else if ((k === 'subpathBreaks' || k === 'closedSubpaths') && alignedSegsDone) {
        continue;
      } else if (u >= 0.5) {
        targetNode[k] = typeof targetVal === 'object' && targetVal !== null ? deepClone(targetVal) : targetVal;
      }
    }
  };

  timeline.action(
    (p) => {
      const u = clamp(p, 0, 1);
      for (const entry of restoreEntries) {
        restoreSingleNode(entry.node, entry.savedClone, u);
      }
    },
    {
      target: node,
      at: start,
      duration,
      ease: safeOpts.ease ?? 'power3.inOut',
      persist: true,
      advance: shouldAdvance,
      sfx,
      meta: { targets: restoreEntries.map((e) => e.node) },
      label: safeOpts.label ?? `restore_${node.id}`,
    },
  );
  return timeline;
}

function subdivideSegmentsForHomotopy(segs, breaks, subdivideSteps) {
  if (subdivideSteps <= 1 || segs.length === 0) {
    return {
      segments: segs.map((seg) => seg.map((pt) => ({ x: pt.x, y: pt.y }))),
      subpathBreaks: [...breaks],
    };
  }
  const nextSegs = [];
  const breakSet = new Set(breaks);
  const nextBreaks = [];
  for (let i = 0; i < segs.length; i++) {
    if (breakSet.has(i)) nextBreaks.push(nextSegs.length);
    let remaining = segs[i].map((pt) => ({ x: pt.x, y: pt.y }));
    for (let k = 0; k < subdivideSteps; k++) {
      if (k === subdivideSteps - 1) {
        nextSegs.push(remaining);
      } else {
        const [left, right] = splitCubicAt(remaining, 1 / (subdivideSteps - k));
        nextSegs.push(left);
        remaining = right;
      }
    }
  }
  return { segments: nextSegs, subpathBreaks: nextBreaks };
}

/**
 * Continuous space-time homotopy deformation `fn(x, y, t) -> { x, y } | [x, y]` over `VectorPath`.
 */
export function homotopy(timeline, pathNode, fn, opts = {}) {
  assertTimeline(timeline, 'homotopy');
  if (!(pathNode instanceof VectorPath)) {
    throw new TypeError(`homotopy requires a VectorPath instance, got ${pathNode?.type ?? typeof pathNode}`);
  }
  if (typeof fn !== 'function') {
    throw new TypeError(`homotopy requires a function fn(x, y, t), got ${typeof fn}`);
  }
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const duration = resolveDuration(safeOpts, 1.0);
  const start = resolveStartTime(timeline, safeOpts);
  const subdivideSteps = safeOpts.subdivideSteps ?? 4;
  if (typeof subdivideSteps !== 'number' || !Number.isInteger(subdivideSteps) || subdivideSteps < 1) {
    throw new RangeError(`homotopy subdivideSteps must be an integer >= 1, got ${subdivideSteps}`);
  }
  const sfx = resolveSfx(safeOpts, 'whoosh');
  const shouldAdvance = safeOpts.advance !== undefined ? safeOpts.advance : safeOpts.at === undefined;

  timeline.registerTarget(pathNode);

  const mapPt = (pt, u) => {
    const res = fn(pt.x, pt.y, u);
    let nx;
    let ny;
    if (Array.isArray(res) && res.length >= 2) {
      nx = res[0];
      ny = res[1];
    } else if (res && typeof res === 'object') {
      nx = res.x;
      ny = res.y;
    } else {
      throw new TypeError('homotopy fn(x, y, t) must return { x, y } or [x, y]');
    }
    if (typeof nx !== 'number' || !Number.isFinite(nx) || typeof ny !== 'number' || !Number.isFinite(ny)) {
      throw new RangeError(`homotopy produced non-finite coordinates (${nx}, ${ny})`);
    }
    return { x: nx, y: ny };
  };

  timeline.action(
    (p) => {
      const u = clamp(p, 0, 1);
      const { segments: liveBaseSegs, subpathBreaks: liveBaseBreaks } = subdivideSegmentsForHomotopy(
        pathNode.segments,
        pathNode.subpathBreaks,
        subdivideSteps,
      );
      pathNode.segments = liveBaseSegs.map(([p0, c1, c2, p1]) => [
        mapPt(p0, u),
        mapPt(c1, u),
        mapPt(c2, u),
        mapPt(p1, u),
      ]);
      pathNode.subpathBreaks = [...liveBaseBreaks];
    },
    {
      target: pathNode,
      at: start,
      duration,
      ease: safeOpts.ease ?? 'linear',
      persist: true,
      advance: shouldAdvance,
      sfx,
      label: safeOpts.label ?? `homotopy_${pathNode.id}`,
    },
  );
  return timeline;
}

/**
 * Complex-plane homotopy `fn({ re, im }, t) -> { re, im } | [re, im]` over `VectorPath`.
 */
export function complexHomotopy(timeline, pathNode, fn, opts = {}) {
  assertTimeline(timeline, 'complexHomotopy');
  if (!(pathNode instanceof VectorPath)) {
    throw new TypeError(`complexHomotopy requires a VectorPath instance, got ${pathNode?.type ?? typeof pathNode}`);
  }
  if (typeof fn !== 'function') {
    throw new TypeError(`complexHomotopy requires a function fn(z, t), got ${typeof fn}`);
  }
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const unitScale = assertFiniteNum(safeOpts.unitScale ?? 1, 'complexHomotopy', 'unitScale');
  if (unitScale <= 0) {
    throw new RangeError(`complexHomotopy unitScale must be > 0, got ${unitScale}`);
  }
  const origin = safeOpts.origin ?? { x: 0, y: 0 };
  const ox = assertFiniteNum(Array.isArray(origin) ? origin[0] : (origin.x ?? 0), 'complexHomotopy', 'origin.x');
  const oy = assertFiniteNum(Array.isArray(origin) ? origin[1] : (origin.y ?? 0), 'complexHomotopy', 'origin.y');
  const yUp = safeOpts.yUp !== false;

  const realFn = (x, y, t) => {
    const z = {
      re: (x - ox) / unitScale,
      im: (yUp ? -(y - oy) : (y - oy)) / unitScale,
    };
    const w = fn(z, t);
    let re;
    let im;
    if (Array.isArray(w) && w.length >= 2) {
      re = w[0];
      im = w[1];
    } else if (w && typeof w === 'object') {
      re = w.re;
      im = w.im;
    } else {
      throw new TypeError('complexHomotopy fn(z, t) must return { re, im } or [re, im]');
    }
    if (typeof re !== 'number' || !Number.isFinite(re) || typeof im !== 'number' || !Number.isFinite(im)) {
      throw new RangeError(`complexHomotopy produced non-finite complex value (${re}, ${im})`);
    }
    return {
      x: ox + re * unitScale,
      y: oy + (yUp ? -im : im) * unitScale,
    };
  };

  return homotopy(timeline, pathNode, realFn, {
    ...safeOpts,
    label: safeOpts.label ?? `complexHomotopy_${pathNode.id}`,
  });
}

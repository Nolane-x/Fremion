/**
 * First-Class Manim Animation Class Hierarchy, Composition & `node.animate` Builder
 * (Wave 9 Milestone 2 / ADR-038)
 *
 * 100% browser-safe ESM, deterministic PRNG/frame-only evaluation, zero module-global mutable counters,
 * deterministic seek invariance across arbitrary forward/backward frame evaluations.
 */

import { Node, Group, deepClone, invertMatrix, transformPoint } from './node.js';
import { PALETTE } from './palette.js';
import { clamp, lerp, resolveEasing, thereAndBack, wiggleRate } from './easing.js';
import {
  VectorPath,
  alignPaths,
  splitCubicAt,
  isGradientDescriptor,
} from '../primitives/vector-path.js';
import { alignContours } from '../primitives/contour-morph.js';
import { MathExpr } from '../primitives/math-expr.js';
import { TransformMatchingMath } from '../primitives/transform-matching-math.js';
import { ShowPassingFlash } from '../primitives/cinema-optics.js';
import {
  CircumscribeRing,
  FlashBurst,
  FocusRing,
  BroadcastRipple,
  transformMatchingShapes,
} from '../primitives/manim-animations.js';

const ANIMATION_TAG = Symbol.for('fremion.animation');
const EPS = 1e-9;
const TWO_PI = Math.PI * 2;
const GRAPHEME_SEGMENTER = new Intl.Segmenter('vi', { granularity: 'grapheme' });

// Class-scoped overrideAnimation registry (WeakMap keyed by constructor -> Map(methodName -> factory))
const _animationOverrides = new WeakMap();

// ============================================================================
// Validation & Math Helpers
// ============================================================================

function normZero(v) {
  return Math.abs(v) < 1e-12 ? 0 : v;
}

function assertPlainOptions(opts, label) {
  if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
    throw new TypeError(`${label} options must be a plain object, got ${Array.isArray(opts) ? 'array' : typeof opts}`);
  }
  return opts && typeof opts === 'object' ? opts : {};
}

function assertNode(node, label, argName = 'mobject') {
  if (!(node instanceof Node)) {
    throw new TypeError(
      `${label} requires a Node instance for "${argName}", got ${node === null ? 'null' : typeof node}`,
    );
  }
  return node;
}

function assertFiniteNum(val, label, argName) {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new RangeError(`${label} "${argName}" must be a finite number, got ${val}`);
  }
  return normZero(val);
}

function assertUnitInterval(val, label, argName) {
  const n = assertFiniteNum(val, label, argName);
  if (n < 0 || n > 1) {
    throw new RangeError(`${label} "${argName}" must be in [0, 1], got ${val}`);
  }
  return n;
}

function capturePreIntroPropsOnce(node) {
  if (!(node instanceof Node) || node._fmPreIntroProps) return;
  const props = {
    opacity: node.opacity,
    visible: node.visible,
  };
  if (typeof node.fillOpacity === 'number') props.fillOpacity = node.fillOpacity;
  if (typeof node.drawProgress === 'number') props.drawProgress = node.drawProgress;
  if (typeof node.revealProgress === 'number') props.revealProgress = node.revealProgress;
  if (typeof node.text === 'string') props.text = node.text;
  node._fmPreIntroProps = props;
}

function getAuthoredOpacity(node) {
  if (!(node instanceof Node)) return 1;
  if (node.opacity > 0.001) return node.opacity;
  const pre = node._fmPreIntroProps?.opacity;
  if (typeof pre === 'number' && pre > 0.001) return pre;
  return 1;
}

function getAuthoredFillOpacity(node, fallback = 0) {
  if (!(node instanceof Node)) return fallback;
  if (typeof node.fillOpacity === 'number' && node.fillOpacity > 0.001) return node.fillOpacity;
  if (node._fmPreIntroProps && typeof node._fmPreIntroProps.fillOpacity === 'number') {
    return node._fmPreIntroProps.fillOpacity;
  }
  return typeof node.fillOpacity === 'number' ? node.fillOpacity : fallback;
}

function getAuthoredText(node) {
  if (!(node instanceof Node)) return '';
  if (typeof node.text === 'string' && node.text.length > 0) return node.text;
  if (node._fmPreIntroProps && typeof node._fmPreIntroProps.text === 'string') {
    return node._fmPreIntroProps.text;
  }
  return typeof node.text === 'string' ? node.text : '';
}

function isDrawableContainer(node) {
  return (
    node instanceof Node
    && typeof node.drawProgress !== 'number'
    && typeof node.revealProgress !== 'number'
    && Array.isArray(node.children)
    && node.children.length > 0
  );
}

function collectDrawableLeaves(root) {
  const leaves = [];
  const containers = [];
  const visited = new Set();
  const walk = (n) => {
    if (!(n instanceof Node) || visited.has(n)) return;
    visited.add(n);
    if (isDrawableContainer(n)) {
      containers.push(n);
      for (const ch of n.children) {
        walk(ch);
      }
    } else {
      leaves.push(n);
    }
  };
  if (isDrawableContainer(root)) {
    walk(root);
  }
  return { leaves, containers };
}

function resolveDynamicPointInParent(targetNode, rawPointOrNode, parsedStatic) {
  if (rawPointOrNode instanceof Node) {
    if (rawPointOrNode.parent === targetNode.parent) {
      return { x: normZero(rawPointOrNode.x), y: normZero(rawPointOrNode.y) };
    }
    const wp = rawPointOrNode.getWorldPosition();
    const local = worldPointToParentLocal(targetNode.parent, wp.x, wp.y);
    return { x: normZero(local.x), y: normZero(local.y) };
  }
  return parsedStatic;
}

function parseVector2D(vec, label, argName) {
  if (vec === null || vec === undefined) return null;
  if (vec instanceof Node) {
    return { x: normZero(vec.x), y: normZero(vec.y) };
  }
  if (Array.isArray(vec)) {
    if (vec.length < 2) {
      throw new RangeError(`${label} "${argName}" array must have at least 2 numeric coordinates`);
    }
    return {
      x: assertFiniteNum(vec[0], label, `${argName}[0]`),
      y: assertFiniteNum(vec[1], label, `${argName}[1]`),
    };
  }
  if (typeof vec === 'object') {
    return {
      x: assertFiniteNum(vec.x, label, `${argName}.x`),
      y: assertFiniteNum(vec.y, label, `${argName}.y`),
    };
  }
  throw new TypeError(`${label} "${argName}" must be [x, y], { x, y }, or Node`);
}

function parseScaleFactor(factor, label) {
  if (typeof factor === 'number') {
    const f = assertFiniteNum(factor, label, 'scale');
    return { x: f, y: f };
  }
  if (Array.isArray(factor) && factor.length >= 2) {
    return {
      x: assertFiniteNum(factor[0], label, 'scale[0]'),
      y: assertFiniteNum(factor[1], label, 'scale[1]'),
    };
  }
  if (factor && typeof factor === 'object') {
    return {
      x: assertFiniteNum(factor.x, label, 'scale.x'),
      y: assertFiniteNum(factor.y, label, 'scale.y'),
    };
  }
  throw new TypeError(`${label} "scale" must be a finite number, [sx, sy], or { x, y }`);
}

function parseCssColor(str) {
  if (typeof str !== 'string') return null;
  const s = str.trim();
  if (s.toLowerCase() === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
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

function promoteSolidToGradient(solidColor, template) {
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

function blendPaint(cA, cB, alpha) {
  if (alpha <= 1e-6) return typeof cA === 'object' && cA !== null ? deepClone(cA) : cA;
  if (alpha >= 1 - 1e-6) return typeof cB === 'object' && cB !== null ? deepClone(cB) : cB;
  const gA = isGradientDescriptor(cA);
  const gB = isGradientDescriptor(cB);
  if (gA || gB) {
    const a = gA ? cA : (typeof cA === 'string' && parseCssColor(cA) ? promoteSolidToGradient(cA, cB) : null);
    const b = gB ? cB : (typeof cB === 'string' && parseCssColor(cB) ? promoteSolidToGradient(cB, cA) : null);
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
          };
        });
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

function hasEarlierOpForTarget(timeline, target, startTime) {
  if (!timeline) return false;
  for (const tw of timeline.tweens || []) {
    if (tw.target === target && tw.start <= startTime + EPS) return true;
  }
  for (const ac of timeline.actions || []) {
    if (ac.target === target && ac.start <= startTime + EPS) return true;
    if (Array.isArray(ac.meta?.targets) && ac.meta.targets.includes(target) && ac.start <= startTime + EPS) {
      return true;
    }
  }
  return false;
}

function worldPointToParentLocal(parentNode, wx, wy) {
  if (parentNode && typeof parentNode.getWorldMatrix === 'function') {
    const inv = invertMatrix(parentNode.getWorldMatrix());
    if (inv) return transformPoint(inv, wx, wy);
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

function resolveTargetCenter(targetOrPoint, label) {
  if (targetOrPoint instanceof Node) {
    const wb = targetOrPoint.getWorldBounds();
    if (wb.width > 0 || wb.height > 0) {
      return { x: wb.x + wb.width * 0.5, y: wb.y + wb.height * 0.5, bounds: wb };
    }
    const wp = targetOrPoint.getWorldPosition();
    return { x: wp.x, y: wp.y, bounds: { x: wp.x, y: wp.y, width: 0, height: 0 } };
  }
  const pt = parseVector2D(targetOrPoint, label, 'targetOrPoint');
  if (!pt) throw new TypeError(`${label} requires a Node, [x, y], or { x, y }`);
  return { x: pt.x, y: pt.y, bounds: null };
}

function isHudDescendant(node, stage = null) {
  if (!(node instanceof Node)) return false;
  const st = stage || node._stage;
  let curr = node;
  while (curr) {
    if ((st && curr === st.hud) || curr.id === 'stage_hud') return true;
    curr = curr.parent;
  }
  return false;
}

function mountOverlayNode(overlayNode, targetOrPoint, opts = {}, ctx = {}) {
  if (overlayNode.parent) return;
  const targetIsNode = targetOrPoint instanceof Node;
  const stage = opts.stage ?? ctx.stage ?? (targetIsNode ? targetOrPoint._stage : null);
  const parent = opts.parent ?? (targetIsNode ? targetOrPoint.parent : null);

  if (stage && typeof stage.add === 'function') {
    if (targetIsNode && isHudDescendant(targetOrPoint, stage) && typeof stage.addHud === 'function') {
      stage.addHud(overlayNode);
      return;
    }
    if (targetIsNode && typeof targetOrPoint.getEffectiveParallax === 'function') {
      overlayNode.parallax = targetOrPoint.getEffectiveParallax();
    }
    stage.add(overlayNode);
    return;
  }
  if (parent && typeof parent.add === 'function') {
    parent.add(overlayNode);
  }
}

function mountNodeIfNeeded(node, ctx = {}, fallbackParent = null) {
  if (!(node instanceof Node) || node.parent) return;
  if (fallbackParent && typeof fallbackParent.add === 'function') {
    fallbackParent.add(node);
    return;
  }
  if (ctx?.stage && typeof ctx.stage.add === 'function') {
    ctx.stage.add(node);
  }
}

const NUMERIC_INTERP_PROPS = [
  'x', 'y', 'scaleX', 'scaleY', 'rotation', 'opacity', 'zIndex',
  'strokeWidth', 'fillOpacity', 'strokeOpacity', 'glowBlur',
  'drawProgress', 'revealProgress',
];

const PAINT_INTERP_PROPS = ['color', 'fill', 'stroke', 'strokeColor', 'glowColor'];

function interpolateNodeToTarget(node, fromSnap, targetNode, u, opts = {}) {
  const pathArc = opts.pathArc ?? 0;
  const mode = opts.mode ?? 'segments';
  const preserveOpacity = opts.preserveOpacity === true;

  const pos = evalChordArc(fromSnap.x, fromSnap.y, targetNode.x, targetNode.y, u, pathArc);
  node.x = normZero(pos.x);
  node.y = normZero(pos.y);

  for (const prop of NUMERIC_INTERP_PROPS) {
    if (prop === 'x' || prop === 'y') continue;
    if (prop === 'opacity' && preserveOpacity) continue;
    if (typeof fromSnap[prop] === 'number' && typeof targetNode[prop] === 'number') {
      node[prop] = normZero(lerp(fromSnap[prop], targetNode[prop], u));
    }
  }

  for (const prop of PAINT_INTERP_PROPS) {
    const a = fromSnap[prop];
    const b = targetNode[prop];
    if (a !== undefined && b !== undefined) {
      if (a === b) {
        node[prop] = typeof b === 'object' && b !== null ? deepClone(b) : b;
      } else if (a != null && b != null) {
        node[prop] = blendPaint(a, b, u);
      } else {
        const chosen = u >= 0.5 ? b : a;
        node[prop] = typeof chosen === 'object' && chosen !== null ? deepClone(chosen) : chosen;
      }
    }
  }

  if (node instanceof VectorPath && targetNode instanceof VectorPath) {
    const fromSegs = Array.isArray(fromSnap.segments) ? fromSnap.segments : [];
    const toSegs = Array.isArray(targetNode.segments) ? targetNode.segments : [];
    if (fromSegs.length > 0 && toSegs.length > 0) {
      let segsA = fromSegs;
      let segsB = toSegs;
      let breaksA = Array.isArray(fromSnap.subpathBreaks) ? fromSnap.subpathBreaks : [0];
      let breaksB = Array.isArray(targetNode.subpathBreaks) ? targetNode.subpathBreaks : [0];
      let closedA = Array.isArray(fromSnap.closedSubpaths) ? fromSnap.closedSubpaths : [false];
      let closedB = Array.isArray(targetNode.closedSubpaths) ? targetNode.closedSubpaths : [false];

      if (opts._alignedPair) {
        segsA = opts._alignedPair.segsA;
        segsB = opts._alignedPair.segsB;
        breaksA = opts._alignedPair.breaksA;
        breaksB = opts._alignedPair.breaksB;
        closedA = opts._alignedPair.closedA;
        closedB = opts._alignedPair.closedB;
      } else if (segsA.length !== segsB.length || mode === 'flubber') {
        const tmpFrom = new VectorPath({
          segments: deepClone(fromSegs),
          subpathBreaks: [...breaksA],
          closedSubpaths: [...closedA],
        });
        const [alignedA, alignedB] = mode === 'flubber'
          ? alignContours(tmpFrom, targetNode, opts)
          : alignPaths(tmpFrom, targetNode);
        segsA = alignedA.segments;
        segsB = alignedB.segments;
        breaksA = alignedA.subpathBreaks;
        breaksB = alignedB.subpathBreaks;
        closedA = alignedA.closedSubpaths;
        closedB = alignedB.closedSubpaths;
      }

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
      node.segments = outSegs;
      node.subpathBreaks = [...(u >= 0.5 ? breaksB : breaksA)];
      node.closedSubpaths = [...(u >= 0.5 ? closedB : closedA)];
    }
  }

  if (typeof node._syncDynamicDomStyles === 'function') {
    node._syncDynamicDomStyles();
  }
  if (typeof node.invalidateBounds === 'function') {
    node.invalidateBounds();
  }

  if (
    Array.isArray(node.children)
    && Array.isArray(targetNode.children)
    && node.children.length > 0
    && node.children.length === targetNode.children.length
  ) {
    const childFromSnaps = opts._childFromSnaps;
    for (let i = 0; i < node.children.length; i++) {
      const ch = node.children[i];
      const tCh = targetNode.children[i];
      if (!ch || !tCh) continue;
      const cSnap = childFromSnaps?.[i] ?? ch._capturePropSnapshot();
      interpolateNodeToTarget(ch, cSnap, tCh, u, {
        ...opts,
        _alignedPair: null,
        _childFromSnaps: null,
      });
    }
  }
}

function captureFamilySnapshots(node) {
  const map = new Map();
  if (!(node instanceof Node)) return map;
  for (const n of node.getFamily({ includeSelf: true })) {
    map.set(n, n._capturePropSnapshot());
  }
  return map;
}

function computeSubmobjectAlpha(easedAlpha, index, total, lagRatio) {
  if (total <= 1 || lagRatio <= 0) return easedAlpha;
  const fullLen = 1 + (total - 1) * lagRatio;
  const start = (index * lagRatio) / fullLen;
  const end = (1 + index * lagRatio) / fullLen;
  if (easedAlpha <= start) return 0;
  if (easedAlpha >= end) return 1;
  return (easedAlpha - start) / (end - start);
}

function arraysEqualExact(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function segmentsMatchSnapshot(liveSegs, snapSegs) {
  if (!Array.isArray(liveSegs) || !Array.isArray(snapSegs) || liveSegs.length !== snapSegs.length) {
    return false;
  }
  for (let i = 0; i < liveSegs.length; i++) {
    const a = liveSegs[i];
    const b = snapSegs[i];
    if (!a || !b || a.length !== b.length) return false;
    for (let j = 0; j < a.length; j++) {
      if (Math.abs(a[j].x - b[j].x) > 1e-9 || Math.abs(a[j].y - b[j].y) > 1e-9) {
        return false;
      }
    }
  }
  return true;
}

function pathGeometryMatchesSnapshot(liveNodeOrSnap, snap) {
  if (!liveNodeOrSnap || !snap) return false;
  if (!segmentsMatchSnapshot(liveNodeOrSnap.segments, snap.segments)) return false;
  const breaksA = Array.isArray(liveNodeOrSnap.subpathBreaks) ? liveNodeOrSnap.subpathBreaks : [0];
  const breaksB = Array.isArray(snap.subpathBreaks) ? snap.subpathBreaks : [0];
  if (!arraysEqualExact(breaksA, breaksB)) return false;
  const closedA = Array.isArray(liveNodeOrSnap.closedSubpaths) ? liveNodeOrSnap.closedSubpaths : [false];
  const closedB = Array.isArray(snap.closedSubpaths) ? snap.closedSubpaths : [false];
  return arraysEqualExact(closedA, closedB);
}

function setFamilyUpdatersSuspended(targets, suspended, startTime = null) {
  const visited = new Set();
  for (const root of targets) {
    if (!(root instanceof Node)) continue;
    for (const n of root.getFamily({ includeSelf: true })) {
      if (visited.has(n)) continue;
      visited.add(n);
      if (suspended) {
        n._animUpdatersSuspended = true;
        if (typeof startTime === 'number' && Number.isFinite(startTime)) {
          n._suspendedAtTime = (typeof n._suspendedAtTime === 'number' && Number.isFinite(n._suspendedAtTime))
            ? Math.min(n._suspendedAtTime, startTime)
            : startTime;
        }
      } else {
        n._animUpdatersSuspended = false;
        n._suspendedAtTime = null;
      }
    }
  }
}

function setFamilyWarpedTime(targets, warpedTime) {
  const visited = new Set();
  for (const root of targets) {
    if (!(root instanceof Node)) continue;
    for (const n of root.getFamily({ includeSelf: true })) {
      if (visited.has(n)) continue;
      visited.add(n);
      n._animWarpedTime = warpedTime;
    }
  }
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

// ============================================================================
// Public Type Guard & Override Registry
// ============================================================================

export function isAnimation(obj) {
  return Boolean(obj && (obj instanceof Animation || obj[ANIMATION_TAG] === true));
}

export function overrideAnimation(TargetClass, methodName, customAnimationFactory) {
  if (typeof TargetClass !== 'function') {
    throw new TypeError(`overrideAnimation requires a class/constructor for TargetClass, got ${typeof TargetClass}`);
  }
  if (typeof methodName !== 'string' || methodName.trim().length === 0) {
    throw new TypeError('overrideAnimation requires a non-empty string methodName');
  }
  if (typeof customAnimationFactory !== 'function') {
    throw new TypeError(`overrideAnimation requires a factory function, got ${typeof customAnimationFactory}`);
  }
  let map = _animationOverrides.get(TargetClass);
  if (!map) {
    map = new Map();
    _animationOverrides.set(TargetClass, map);
  }
  map.set(methodName.trim(), customAnimationFactory);
}

function findAnimationOverride(node, methodName) {
  if (!node || typeof node !== 'object') return null;
  let proto = Object.getPrototypeOf(node);
  while (proto) {
    const ctor = proto.constructor;
    if (ctor && _animationOverrides.has(ctor)) {
      const map = _animationOverrides.get(ctor);
      if (map.has(methodName)) return map.get(methodName);
    }
    proto = Object.getPrototypeOf(proto);
  }
  return null;
}

// ============================================================================
// Animation Base Class
// ============================================================================

export class Animation {
  constructor(mobject = null, opts = {}) {
    const safeOpts = assertPlainOptions(opts, this.constructor.name);
    if (mobject !== null && mobject !== undefined && !(mobject instanceof Node)) {
      throw new TypeError(
        `${this.constructor.name} mobject must be a Node or null, got ${typeof mobject}`,
      );
    }

    const allowZeroDuration = Boolean(safeOpts._allowZeroDuration);
    const rawRunTime = safeOpts.runTime !== undefined
      ? safeOpts.runTime
      : (safeOpts.duration !== undefined ? safeOpts.duration : 1.0);
    if (
      typeof rawRunTime !== 'number'
      || !Number.isFinite(rawRunTime)
      || (allowZeroDuration ? rawRunTime < 0 : rawRunTime <= 0)
    ) {
      throw new RangeError(
        `${this.constructor.name} runTime must be a finite number ${allowZeroDuration ? '>= 0' : '> 0'}, got ${rawRunTime}`,
      );
    }

    const rawRateFunc = safeOpts.rateFunc !== undefined
      ? safeOpts.rateFunc
      : (safeOpts.ease !== undefined ? safeOpts.ease : 'smooth');
    const rateFunc = resolveEasing(rawRateFunc);

    const lagRatio = safeOpts.lagRatio ?? 0;
    if (typeof lagRatio !== 'number' || !Number.isFinite(lagRatio) || lagRatio < 0) {
      throw new RangeError(`${this.constructor.name} lagRatio must be a finite number >= 0, got ${lagRatio}`);
    }

    this[ANIMATION_TAG] = true;
    this.mobject = mobject ?? null;
    this.runTime = normZero(rawRunTime);
    this.rateFunc = rateFunc;
    this.rateFuncSpec = rawRateFunc;
    this.lagRatio = normZero(lagRatio);
    this.remover = Boolean(safeOpts.remover ?? false);
    this.introducer = Boolean(safeOpts.introducer ?? false);
    this.suspendMobjectUpdating = Boolean(safeOpts.suspendMobjectUpdating ?? true);
    this.name = typeof safeOpts.name === 'string' && safeOpts.name.trim().length > 0
      ? safeOpts.name.normalize('NFC')
      : this.constructor.name;
    this.audio = safeOpts.audio !== undefined ? safeOpts.audio : (safeOpts.sfx !== undefined ? safeOpts.sfx : null);

    this._started = false;
    this._startSnapshot = null;
    this._submobjectSnapshots = null;
    this._ctx = {};
    this._introTargetOpacity = 1;
    this._introTargetVisible = true;
    this._supportsSubmobjectLag = true;
  }

  getRunTime() {
    return this.runTime;
  }

  getTotalDuration() {
    return this.getRunTime();
  }

  getAllMobjects() {
    return this.mobject instanceof Node ? [this.mobject] : [];
  }

  begin(ctx = {}) {
    this._ctx = ctx && typeof ctx === 'object' ? ctx : {};
    this._started = true;
    this._allMobjectSnapshots = new Map();
    for (const m of this.getAllMobjects()) {
      if (m instanceof Node && !this._allMobjectSnapshots.has(m)) {
        this._allMobjectSnapshots.set(m, captureFamilySnapshots(m));
      }
    }
    if (this.mobject instanceof Node) {
      this._startSnapshot = this.mobject._capturePropSnapshot();
      this._introTargetOpacity = getAuthoredOpacity(this.mobject);
      this._introTargetVisible = this.mobject.visible !== false;
      if (this.mobject.children.length > 0) {
        this._submobjectSnapshots = this.mobject.children.map((ch) => ({
          node: ch,
          snap: ch._capturePropSnapshot(),
        }));
      } else {
        this._submobjectSnapshots = [];
      }
    }
    return this;
  }

  _restoreStandaloneStartState() {
    if (!this._allMobjectSnapshots) return;
    for (const famMap of this._allMobjectSnapshots.values()) {
      for (const [node, snap] of famMap.entries()) {
        node._applyPropSnapshot(snap);
      }
    }
  }

  interpolate(alpha, ctx = this._ctx) {
    if (typeof alpha !== 'number' || !Number.isFinite(alpha)) {
      throw new RangeError(`${this.name}.interpolate alpha must be finite, got ${alpha}`);
    }
    const evalCtx = ctx && typeof ctx === 'object' ? ctx : this._ctx;
    if (!this._started) {
      this.begin(evalCtx);
    }
    if (!evalCtx?._inTimelineEval) {
      this._restoreStandaloneStartState();
    }
    const clamped = clamp(alpha, 0, 1);
    const eased = this.rateFunc(clamped);

    if (
      this._supportsSubmobjectLag
      && this.lagRatio > 0
      && this.mobject instanceof Node
      && this.mobject.children.length > 0
    ) {
      const children = this.mobject.children;
      const total = children.length;
      if (this.introducer && clamped > 1e-6) {
        this.mobject.visible = true;
        if (this.mobject.opacity <= 0.001) {
          this.mobject.opacity = this._introTargetOpacity;
        }
      }
      for (let i = 0; i < total; i++) {
        const sub = children[i];
        const startSnap = this._submobjectSnapshots?.[i]?.snap ?? sub._capturePropSnapshot();
        const rawSub = computeSubmobjectAlpha(clamped, i, total, this.lagRatio);
        const easedSub = this.rateFunc(rawSub);
        this.interpolateSubmobject(sub, startSnap, easedSub, evalCtx, rawSub);
      }
      return this;
    }

    this.interpolateMobject(eased, evalCtx, clamped);
    return this;
  }

  interpolateMobject(_alpha, _ctx, _rawAlpha) {
    // Base no-op; overridden by subclasses
  }

  interpolateSubmobject(sub, startSub, alpha, _ctx, rawAlpha = alpha) {
    if (!(sub instanceof Node) || !startSub) return;
    if (this.introducer) {
      const targetOp = startSub.opacity > 0.001 ? startSub.opacity : getAuthoredOpacity(sub);
      sub.visible = rawAlpha > 1e-6;
      sub.opacity = normZero(clamp(lerp(0, targetOp, alpha), 0, 1));
    } else if (this.remover) {
      sub.opacity = normZero(clamp(lerp(startSub.opacity ?? 1, 0, alpha), 0, 1));
      if (rawAlpha >= 1 - 1e-6) sub.visible = false;
    }
  }

  finish(ctx = this._ctx) {
    if (!this._started) {
      this.begin(ctx);
    }
    this.interpolate(1, ctx);
    if (this.remover && this.mobject instanceof Node) {
      this.mobject.visible = false;
      this.mobject.opacity = 0;
    }
    return this;
  }

  _registerSnapshotMobject(node) {
    if (!(node instanceof Node)) return;
    if (!this._allMobjectSnapshots) this._allMobjectSnapshots = new Map();
    if (!this._allMobjectSnapshots.has(node)) {
      this._allMobjectSnapshots.set(node, captureFamilySnapshots(node));
    }
  }

  _hideBeforeStart(touched = null) {
    if (this.introducer && this.mobject instanceof Node && (!touched || !touched.has(this.mobject))) {
      this.mobject.visible = false;
      this.mobject.opacity = 0;
    }
  }

  _prepareScheduleOnTimeline(timeline, startTime, ctx) {
    if (this.mobject instanceof Node) {
      mountNodeIfNeeded(this.mobject, ctx);
      if (this.introducer && !hasEarlierOpForTarget(timeline, this.mobject, startTime)) {
        capturePreIntroPropsOnce(this.mobject);
        this.mobject.visible = false;
        this.mobject.opacity = 0;
      }
    }
  }

  _hasDynamicDuration() {
    return false;
  }

  _resolveDynamicDuration(_timeline, _startTime, _ctx) {
    return this.getTotalDuration();
  }

  schedule(timeline, startTime = timeline?.cursor ?? 0, ctx = {}) {
    if (!timeline || typeof timeline.action !== 'function' || typeof timeline.to !== 'function') {
      throw new TypeError(`${this.name}.schedule requires a Timeline instance`);
    }
    if (typeof startTime !== 'number' || !Number.isFinite(startTime) || startTime < 0) {
      throw new RangeError(`${this.name}.schedule startTime must be a finite number >= 0, got ${startTime}`);
    }

    const safeCtx = ctx && typeof ctx === 'object' ? ctx : {};
    const totalDur = this.getTotalDuration();

    this.begin(safeCtx);
    const targets = this.getAllMobjects();
    for (const t of targets) {
      if (t instanceof Node) {
        timeline.registerTarget(t);
      }
    }
    this._prepareScheduleOnTimeline(timeline, startTime, safeCtx);

    const endTime = startTime + totalDur;
    if (totalDur <= 0) {
      if (this.audio) {
        timeline.sfx(this.audio, startTime);
      }
      if (safeCtx.advance === true) {
        timeline.cursor = Math.max(timeline.cursor, endTime);
      }
      return { startTime, endTime, duration: 0 };
    }

    const actionOpts = {
      at: startTime,
      duration: totalDur,
      ease: 'linear',
      persist: true,
      advance: safeCtx.advance === true,
      label: `${this.name}_${this.mobject?.id ?? 'anim'}`,
    };
    if (targets.length === 1) {
      actionOpts.target = targets[0];
    } else if (targets.length > 1) {
      actionOpts.target = targets[0];
      actionOpts.meta = { targets };
    }
    if (this.audio) {
      actionOpts.sfx = this.audio;
    }

    const evalCtx = { ...safeCtx, _inTimelineEval: true, _groupStartTime: startTime, _timeline: timeline };
    const effectiveSuspend = safeCtx._suspendOverride !== undefined
      ? Boolean(safeCtx._suspendOverride)
      : this.suspendMobjectUpdating;
    timeline.action((rawP) => {
      const p = clamp(rawP, 0, 1);
      const isActive = p < 1 - 1e-9;
      if (isActive && effectiveSuspend && targets.length > 0) {
        setFamilyUpdatersSuspended(targets, true, startTime);
      }
      if (!isActive) {
        this.finish(evalCtx);
      } else {
        this.interpolate(p, evalCtx);
      }
    }, actionOpts);

    return { startTime, endTime, duration: totalDur };
  }
}

// ============================================================================
// Core Animation Classes
// ============================================================================

export class Wait extends Animation {
  constructor(duration = 1.0, opts = {}) {
    let resolvedDur = duration;
    let resolvedOpts = opts;
    if (duration && typeof duration === 'object' && !Array.isArray(duration)) {
      resolvedOpts = duration;
      resolvedDur = duration.runTime ?? duration.duration ?? 1.0;
    }
    const safeOpts = assertPlainOptions(resolvedOpts, 'Wait');
    if (safeOpts.stopCondition !== undefined && safeOpts.stopCondition !== null && typeof safeOpts.stopCondition !== 'function') {
      throw new TypeError(`Wait stopCondition must be a function, got ${typeof safeOpts.stopCondition}`);
    }
    super(null, {
      ...safeOpts,
      runTime: resolvedDur,
      rateFunc: safeOpts.rateFunc ?? safeOpts.ease ?? 'linear',
      suspendMobjectUpdating: false,
      _allowZeroDuration: true,
    });
    this.stopCondition = safeOpts.stopCondition ?? null;
    this._maxRunTime = this.runTime;
  }

  interpolateMobject(_alpha, _ctx) {
    // Wait intentionally leaves scene state untouched while updaters run
  }

  _hasDynamicDuration() {
    return typeof this.stopCondition === 'function';
  }

  _resolveDynamicDuration(timeline, startTime, ctx = {}) {
    if (typeof this.stopCondition !== 'function') {
      return this.runTime;
    }
    const safeCtx = ctx && typeof ctx === 'object' ? ctx : {};
    const fps = safeCtx.fps ?? timeline.fps ?? 60;
    const maxDuration = this._maxRunTime;
    const maxFrames = Math.max(0, Math.round(maxDuration * fps));
    const wasBaked = Boolean(timeline._baked);
    const prevPlainSnaps = !wasBaked && timeline._plainSnapshots instanceof Map
      ? new Map(timeline._plainSnapshots)
      : null;
    const uninitializedNodes = !wasBaked ? [] : null;
    if (uninitializedNodes) {
      const visited = new Set();
      const collectUninit = (obj) => {
        if (!obj || typeof obj !== 'object' || visited.has(obj)) return;
        visited.add(obj);
        if (obj instanceof Node && obj._initialState === null) {
          uninitializedNodes.push(obj);
        }
        if (Array.isArray(obj.children)) {
          for (const ch of obj.children) collectUninit(ch);
        }
      };
      if (timeline._rootNodes) {
        for (const r of timeline._rootNodes) collectUninit(r);
      }
      if (timeline._targets) {
        for (const t of timeline._targets) collectUninit(t);
      }
      if (timeline._cameras) {
        for (const c of timeline._cameras) collectUninit(c);
      }
    }

    let resolvedDuration = maxDuration;
    try {
      if (!wasBaked) timeline.bake();
      for (let k = 0; k <= maxFrames; k++) {
        const tEval = startTime + k / fps;
        const frameEval = Math.round(tEval * fps);
        timeline.evaluateTime(tEval);
        if (this.stopCondition({
          time: tEval,
          frame: frameEval,
          scene: safeCtx.scene ?? null,
          timeline,
        })) {
          resolvedDuration = normZero(Math.min(maxDuration, k / fps));
          break;
        }
      }
    } finally {
      if (typeof timeline._resetAllTargets === 'function') {
        timeline._resetAllTargets();
      }
      if (!wasBaked) {
        for (const node of uninitializedNodes) {
          node._initialState = null;
        }
        if (prevPlainSnaps && timeline._plainSnapshots instanceof Map) {
          timeline._plainSnapshots.clear();
          for (const [k, v] of prevPlainSnaps.entries()) {
            timeline._plainSnapshots.set(k, v);
          }
        }
        timeline._baked = false;
      }
    }
    this.runTime = resolvedDuration;
    return resolvedDuration;
  }

  schedule(timeline, startTime = timeline?.cursor ?? 0, ctx = {}) {
    if (!timeline || typeof timeline.action !== 'function' || typeof timeline.to !== 'function') {
      throw new TypeError(`${this.name}.schedule requires a Timeline instance`);
    }
    if (typeof startTime !== 'number' || !Number.isFinite(startTime) || startTime < 0) {
      throw new RangeError(`${this.name}.schedule startTime must be a finite number >= 0, got ${startTime}`);
    }
    const safeCtx = ctx && typeof ctx === 'object' ? ctx : {};
    if (typeof this.stopCondition === 'function') {
      this._resolveDynamicDuration(timeline, startTime, safeCtx);
    }
    return super.schedule(timeline, startTime, safeCtx);
  }
}

export class FadeIn extends Animation {
  constructor(mobject, opts = {}) {
    assertNode(mobject, 'FadeIn');
    const safeOpts = assertPlainOptions(opts, 'FadeIn');
    const shift = safeOpts.shift !== undefined && safeOpts.shift !== null
      ? parseVector2D(safeOpts.shift, 'FadeIn', 'shift')
      : null;
    const scale = safeOpts.scale !== undefined && safeOpts.scale !== null
      ? parseScaleFactor(safeOpts.scale, 'FadeIn')
      : { x: 1, y: 1 };
    if (scale.x <= 0 || scale.y <= 0) {
      throw new RangeError(`FadeIn scale must be > 0, got [${scale.x}, ${scale.y}]`);
    }
    const targetPosition = safeOpts.targetPosition !== undefined && safeOpts.targetPosition !== null
      ? parseVector2D(safeOpts.targetPosition, 'FadeIn', 'targetPosition')
      : null;

    super(mobject, {
      runTime: 1.0,
      introducer: true,
      ...safeOpts,
    });

    this.shift = shift;
    this.scale = scale;
    this.targetPosition = targetPosition;
    this._rawTargetPosition = safeOpts.targetPosition ?? null;
    this.targetOpacity = safeOpts.targetOpacity !== undefined
      ? assertUnitInterval(safeOpts.targetOpacity, 'FadeIn', 'targetOpacity')
      : null;
  }

  _applyFadeInToNode(node, alpha, rawAlpha, targetOpacity) {
    const restX = node.x;
    const restY = node.y;
    const restSx = Math.abs(node.scaleX) > 1e-6 ? node.scaleX : 1;
    const restSy = Math.abs(node.scaleY) > 1e-6 ? node.scaleY : 1;

    let startX = restX;
    let startY = restY;
    if (this._rawTargetPosition !== null) {
      const tp = resolveDynamicPointInParent(node, this._rawTargetPosition, this.targetPosition);
      startX = tp.x;
      startY = tp.y;
    } else if (this.shift) {
      startX = restX - this.shift.x;
      startY = restY - this.shift.y;
    }

    node.x = normZero(lerp(startX, restX, alpha));
    node.y = normZero(lerp(startY, restY, alpha));
    node.scaleX = normZero(lerp(restSx * this.scale.x, restSx, alpha));
    node.scaleY = normZero(lerp(restSy * this.scale.y, restSy, alpha));
    node.opacity = normZero(clamp(lerp(0, targetOpacity, alpha), 0, 1));
    node.visible = rawAlpha > 1e-6;
  }

  interpolateMobject(eased, _ctx, rawAlpha) {
    const m = this.mobject;
    const dstOp = this.targetOpacity ?? this._introTargetOpacity ?? 1;
    const raw = typeof rawAlpha === 'number' ? rawAlpha : eased;
    if (raw >= 1 - 1e-6) {
      m.opacity = dstOp;
      m.visible = true;
      return;
    }
    this._applyFadeInToNode(m, eased, raw, dstOp);
  }

  interpolateSubmobject(sub, startSub, subAlpha, _ctx, rawSubAlpha = subAlpha) {
    const dstOp = this.targetOpacity ?? (startSub?.opacity > 0.001 ? startSub.opacity : getAuthoredOpacity(sub));
    if (rawSubAlpha >= 1 - 1e-6) {
      sub.opacity = dstOp;
      sub.visible = true;
      return;
    }
    this._applyFadeInToNode(sub, subAlpha, rawSubAlpha, dstOp);
  }
}

export class FadeOut extends Animation {
  constructor(mobject, opts = {}) {
    assertNode(mobject, 'FadeOut');
    const safeOpts = assertPlainOptions(opts, 'FadeOut');
    const shift = safeOpts.shift !== undefined && safeOpts.shift !== null
      ? parseVector2D(safeOpts.shift, 'FadeOut', 'shift')
      : null;
    const scale = safeOpts.scale !== undefined && safeOpts.scale !== null
      ? parseScaleFactor(safeOpts.scale, 'FadeOut')
      : { x: 1, y: 1 };
    if (scale.x < 0 || scale.y < 0) {
      throw new RangeError(`FadeOut scale must be >= 0, got [${scale.x}, ${scale.y}]`);
    }
    const targetPosition = safeOpts.targetPosition !== undefined && safeOpts.targetPosition !== null
      ? parseVector2D(safeOpts.targetPosition, 'FadeOut', 'targetPosition')
      : null;

    super(mobject, {
      runTime: 1.0,
      remover: true,
      ...safeOpts,
    });

    this.shift = shift;
    this.scale = scale;
    this.targetPosition = targetPosition;
    this._rawTargetPosition = safeOpts.targetPosition ?? null;
  }

  _applyFadeOutToNode(node, alpha, rawAlpha = alpha) {
    const startX = node.x;
    const startY = node.y;
    const startSx = node.scaleX;
    const startSy = node.scaleY;
    const startOp = node.opacity;

    let endX = startX;
    let endY = startY;
    if (this._rawTargetPosition !== null) {
      const tp = resolveDynamicPointInParent(node, this._rawTargetPosition, this.targetPosition);
      endX = tp.x;
      endY = tp.y;
    } else if (this.shift) {
      endX = startX + this.shift.x;
      endY = startY + this.shift.y;
    }

    node.x = normZero(lerp(startX, endX, alpha));
    node.y = normZero(lerp(startY, endY, alpha));
    node.scaleX = normZero(lerp(startSx, startSx * this.scale.x, alpha));
    node.scaleY = normZero(lerp(startSy, startSy * this.scale.y, alpha));
    node.opacity = normZero(clamp(lerp(startOp, 0, alpha), 0, 1));
    if (rawAlpha >= 1 - 1e-6 && this.remover) {
      node.visible = false;
      node.opacity = 0;
    }
  }

  interpolateMobject(eased, _ctx, rawAlpha) {
    const raw = typeof rawAlpha === 'number' ? rawAlpha : eased;
    this._applyFadeOutToNode(this.mobject, eased, raw);
  }

  interpolateSubmobject(sub, _startSub, subAlpha, _ctx, rawSubAlpha = subAlpha) {
    this._applyFadeOutToNode(sub, subAlpha, rawSubAlpha);
  }
}

export class Rotate extends Animation {
  constructor(mobject, opts = {}) {
    assertNode(mobject, 'Rotate');
    const safeOpts = assertPlainOptions(opts, 'Rotate');
    const angle = assertFiniteNum(safeOpts.angle ?? Math.PI, 'Rotate', 'angle');
    const aboutPoint = safeOpts.aboutPoint !== undefined && safeOpts.aboutPoint !== null
      ? parseVector2D(safeOpts.aboutPoint, 'Rotate', 'aboutPoint')
      : null;

    super(mobject, {
      runTime: 1.0,
      ...safeOpts,
    });
    this.angle = angle;
    this.aboutPoint = aboutPoint;
    this._rawAboutPoint = safeOpts.aboutPoint ?? null;
    this._supportsSubmobjectLag = false;
  }

  interpolateMobject(eased) {
    const m = this.mobject;
    const theta = this.angle * eased;
    if (this._rawAboutPoint !== null) {
      const pivot = resolveDynamicPointInParent(m, this._rawAboutPoint, this.aboutPoint);
      const cos = Math.cos(theta);
      const sin = Math.sin(theta);
      const vx = m.x - pivot.x;
      const vy = m.y - pivot.y;
      m.x = normZero(pivot.x + vx * cos - vy * sin);
      m.y = normZero(pivot.y + vx * sin + vy * cos);
    }
    m.rotation = normZero(m.rotation + theta);
  }
}

function buildArcLengthPolylineSampler(rawPoints, label) {
  if (!Array.isArray(rawPoints) || rawPoints.length < 2) {
    throw new RangeError(`${label} polyline path requires at least 2 points`);
  }
  const pts = rawPoints.map((p, idx) => parseVector2D(p, label, `path[${idx}]`));
  const cum = new Float64Array(pts.length);
  for (let i = 1; i < pts.length; i++) {
    cum[i] = cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  const totalLen = cum[pts.length - 1];

  return (u) => {
    const t = clamp(u, 0, 1);
    if (totalLen <= 1e-12) {
      return { x: pts[0].x, y: pts[0].y, tx: 1, ty: 0 };
    }
    const target = t * totalLen;
    for (let i = 1; i < pts.length; i++) {
      if (target <= cum[i] + 1e-12 || i === pts.length - 1) {
        const segLen = cum[i] - cum[i - 1];
        const frac = segLen > 1e-12 ? clamp((target - cum[i - 1]) / segLen, 0, 1) : 0;
        const dx = pts[i].x - pts[i - 1].x;
        const dy = pts[i].y - pts[i - 1].y;
        const mag = Math.hypot(dx, dy) || 1;
        return {
          x: lerp(pts[i - 1].x, pts[i].x, frac),
          y: lerp(pts[i - 1].y, pts[i].y, frac),
          tx: dx / mag,
          ty: dy / mag,
        };
      }
    }
    const last = pts[pts.length - 1];
    const prev = pts[pts.length - 2];
    const mag = Math.hypot(last.x - prev.x, last.y - prev.y) || 1;
    return { x: last.x, y: last.y, tx: (last.x - prev.x) / mag, ty: (last.y - prev.y) / mag };
  };
}

function buildPathSampler(path, mobject, label) {
  if (path instanceof VectorPath) {
    return (u) => {
      const t = clamp(u, 0, 1);
      const pt = path.getPointAt(t);
      const tan = path.getTangentAt(t);
      const mat = path.parent === mobject.parent ? path.getLocalMatrix() : path.getWorldMatrix();
      let worldPt = transformPoint(mat, pt.x, pt.y);
      let tx = mat[0] * tan.x + mat[2] * tan.y;
      let ty = mat[1] * tan.x + mat[3] * tan.y;
      if (path.parent !== mobject.parent && mobject.parent) {
        const inv = invertMatrix(mobject.parent.getWorldMatrix());
        if (inv) {
          worldPt = transformPoint(inv, worldPt.x, worldPt.y);
          const ltx = inv[0] * tx + inv[2] * ty;
          const lty = inv[1] * tx + inv[3] * ty;
          tx = ltx;
          ty = lty;
        }
      }
      const mag = Math.hypot(tx, ty) || 1;
      return { x: worldPt.x, y: worldPt.y, tx: tx / mag, ty: ty / mag };
    };
  }
  if (Array.isArray(path)) {
    return buildArcLengthPolylineSampler(path, label);
  }
  if (typeof path === 'function') {
    const evalFn = (u) => parseVector2D(path(clamp(u, 0, 1)), label, 'path(alpha)');
    return (u) => {
      const t = clamp(u, 0, 1);
      const p = evalFn(t);
      const h = 1e-4;
      const p0 = evalFn(Math.max(0, t - h));
      const p1 = evalFn(Math.min(1, t + h));
      const dx = p1.x - p0.x;
      const dy = p1.y - p0.y;
      const mag = Math.hypot(dx, dy) || 1;
      return { x: p.x, y: p.y, tx: dx / mag, ty: dy / mag };
    };
  }
  throw new TypeError(`${label} path must be a VectorPath, point array, or function (alpha) => [x, y]`);
}

export class MoveAlongPath extends Animation {
  constructor(mobject, path, opts = {}) {
    assertNode(mobject, 'MoveAlongPath');
    const safeOpts = assertPlainOptions(opts, 'MoveAlongPath');
    const sampler = buildPathSampler(path, mobject, 'MoveAlongPath');
    const rotationOffset = assertFiniteNum(safeOpts.rotationOffset ?? 0, 'MoveAlongPath', 'rotationOffset');
    super(mobject, {
      runTime: 1.0,
      ...safeOpts,
    });
    this.path = path;
    this.rotateAlongPath = Boolean(safeOpts.rotateAlongPath ?? false);
    this.rotationOffset = rotationOffset;
    this._sampler = sampler;
    this._supportsSubmobjectLag = false;
  }

  interpolateMobject(eased) {
    const sample = this._sampler(eased);
    this.mobject.x = normZero(sample.x);
    this.mobject.y = normZero(sample.y);
    if (this.rotateAlongPath) {
      this.mobject.rotation = normZero(Math.atan2(sample.ty, sample.tx) + this.rotationOffset);
    }
  }
}

export class MoveToTarget extends Animation {
  constructor(mobject, opts = {}) {
    assertNode(mobject, 'MoveToTarget');
    if (!(mobject.target instanceof Node)) {
      throw new Error(
        `MoveToTarget requires mobject "${mobject.id}" to have a .target Node; call mobject.generateTarget() first`,
      );
    }
    const safeOpts = assertPlainOptions(opts, 'MoveToTarget');
    const pathArc = assertFiniteNum(safeOpts.pathArc ?? 0, 'MoveToTarget', 'pathArc');
    super(mobject, {
      runTime: 1.0,
      ...safeOpts,
    });
    this.pathArc = pathArc;
    this._frozenTarget = mobject.target.copy();
    this._supportsSubmobjectLag = false;
  }

  interpolateMobject(eased) {
    const m = this.mobject;
    const liveSnap = m._capturePropSnapshot();
    const childSnaps = m.children.map((ch) => ch._capturePropSnapshot());
    interpolateNodeToTarget(m, liveSnap, this._frozenTarget, eased, {
      pathArc: this.pathArc,
      _childFromSnaps: childSnaps,
    });
  }
}

export class ApplyFunction extends Animation {
  constructor(fnOrMobject, mobjectOrFn, opts = {}) {
    let fn;
    let mobject;
    if (typeof fnOrMobject === 'function') {
      fn = fnOrMobject;
      mobject = mobjectOrFn;
    } else if (fnOrMobject instanceof Node && typeof mobjectOrFn === 'function') {
      mobject = fnOrMobject;
      fn = mobjectOrFn;
    } else {
      throw new TypeError('ApplyFunction requires (fn, mobject, opts)');
    }
    assertNode(mobject, 'ApplyFunction');
    const safeOpts = assertPlainOptions(opts, 'ApplyFunction');
    if (safeOpts.pointwise !== undefined && typeof safeOpts.pointwise !== 'boolean') {
      throw new TypeError(`ApplyFunction "pointwise" must be a boolean, got ${typeof safeOpts.pointwise}`);
    }
    const pathArc = assertFiniteNum(safeOpts.pathArc ?? 0, 'ApplyFunction', 'pathArc');
    super(mobject, {
      runTime: 1.0,
      ...safeOpts,
    });
    this.fn = fn;
    this.pointwise = safeOpts.pointwise;
    this.pathArc = pathArc;
    this._supportsSubmobjectLag = false;
  }

  _callPointwiseFn(x, y) {
    if (this.fn.length === 1) {
      let arrErr = null;
      try {
        const res = this.fn([x, y]);
        const parsed = parseVector2D(res, 'ApplyFunction', 'fn([x, y])');
        if (parsed) return parsed;
      } catch (err) {
        arrErr = err;
      }
      try {
        const resObj = this.fn({ x, y });
        const parsedObj = parseVector2D(resObj, 'ApplyFunction', 'fn({ x, y })');
        if (parsedObj) return parsedObj;
      } catch {
        if (arrErr) throw arrErr;
      }
    }
    const res = this.fn(x, y);
    return parseVector2D(res, 'ApplyFunction', 'fn(x, y)');
  }

  _applyPointwiseToNode(node) {
    if (node instanceof VectorPath) {
      node.applyFunction((x, y) => this._callPointwiseFn(x, y));
      return;
    }
    if (Array.isArray(node.children) && node.children.length > 0) {
      for (const ch of node.children) {
        this._applyPointwiseToNode(ch);
      }
      return;
    }
    const mapped = this._callPointwiseFn(node.x, node.y);
    node.x = normZero(mapped.x);
    node.y = normZero(mapped.y);
  }

  _buildTargetCopy(liveNode) {
    const copy = liveNode.copy();
    const parentRef = liveNode.parent;
    if (this.pointwise === true || (this.pointwise !== false && liveNode instanceof VectorPath && this.fn.length >= 2)) {
      this._applyPointwiseToNode(copy);
      return copy;
    }
    try {
      if (parentRef) copy.parent = parentRef;
      const res = this.fn(copy);
      if (res instanceof Node) {
        return res;
      }
      if (
        liveNode instanceof VectorPath
        && res != null
        && (Array.isArray(res) || (typeof res === 'object' && typeof res.x === 'number' && typeof res.y === 'number'))
      ) {
        const pwCopy = liveNode.copy();
        pwCopy.applyFunction((x, y) => this._callPointwiseFn(x, y));
        return pwCopy;
      }
      return copy;
    } finally {
      if (parentRef) copy.parent = null;
    }
  }

  interpolateMobject(eased) {
    const m = this.mobject;
    const liveSnap = m._capturePropSnapshot();
    const childSnaps = m.children.map((ch) => ch._capturePropSnapshot());
    const targetCopy = this._buildTargetCopy(m);
    interpolateNodeToTarget(m, liveSnap, targetCopy, eased, {
      pathArc: this.pathArc,
      _childFromSnaps: childSnaps,
    });
  }
}

// ============================================================================
// ChangeSpeed — Exact Closed-Form Piecewise Time-Warp Modifier
// ============================================================================

function normalizeSpeedInfo(speedInfo) {
  let pairs = [];
  const isArrayInput = Array.isArray(speedInfo);
  if (isArrayInput) {
    if (speedInfo.length === 0) {
      throw new RangeError('ChangeSpeed speedInfo array must not be empty');
    }
    for (let i = 0; i < speedInfo.length; i++) {
      const item = speedInfo[i];
      if (!Array.isArray(item) || item.length < 2) {
        throw new TypeError(`ChangeSpeed speedInfo[${i}] must be [alpha, speed]`);
      }
      if (typeof item[0] !== 'number' || typeof item[1] !== 'number') {
        throw new TypeError(`ChangeSpeed speedInfo[${i}] entries must be numbers`);
      }
      pairs.push([item[0], item[1]]);
    }
  } else if (speedInfo && typeof speedInfo === 'object') {
    const entries = Object.entries(speedInfo);
    if (entries.length === 0) {
      throw new RangeError('ChangeSpeed speedInfo object must not be empty');
    }
    for (const [k, v] of entries) {
      if (typeof k !== 'string' || k.trim().length === 0) {
        throw new RangeError('ChangeSpeed breakpoint key must be a finite numeric string in [0, 1]');
      }
      if (typeof v !== 'number') {
        throw new TypeError(`ChangeSpeed speed at alpha="${k}" must be a number, got ${typeof v}`);
      }
      const alpha = Number(k);
      pairs.push([alpha, v]);
    }
  } else {
    throw new TypeError('ChangeSpeed speedInfo must be a plain object { alpha: speed } or array [[alpha, speed], ...]');
  }

  for (let i = 0; i < pairs.length; i++) {
    const [a, s] = pairs[i];
    if (typeof a !== 'number' || !Number.isFinite(a) || a < 0 || a > 1) {
      throw new RangeError(`ChangeSpeed breakpoint alpha must be finite in [0, 1], got ${a}`);
    }
    if (typeof s !== 'number' || !Number.isFinite(s) || s <= 0) {
      throw new RangeError(`ChangeSpeed speed at alpha=${a} must be a finite number > 0, got ${s}`);
    }
    if (isArrayInput && i > 0 && a <= pairs[i - 1][0] + 1e-12) {
      throw new RangeError(
        `ChangeSpeed speedInfo array alphas must be strictly increasing, got ${a} after ${pairs[i - 1][0]} at index ${i}`,
      );
    }
  }

  if (!isArrayInput) {
    pairs.sort((p1, p2) => p1[0] - p2[0]);
    for (let i = 1; i < pairs.length; i++) {
      if (Math.abs(pairs[i][0] - pairs[i - 1][0]) < 1e-12) {
        throw new RangeError(`ChangeSpeed duplicate breakpoint alpha=${pairs[i][0]}`);
      }
    }
  }

  if (pairs[0][0] > 1e-12) {
    pairs.unshift([0, pairs[0][1]]);
  } else {
    pairs[0][0] = 0;
  }
  if (pairs[pairs.length - 1][0] < 1 - 1e-12) {
    pairs.push([1, pairs[pairs.length - 1][1]]);
  } else {
    pairs[pairs.length - 1][0] = 1;
  }

  return pairs;
}

function integrateSpeedSubsegment(baseRunTime, daSpan, v0, v1, deltaA) {
  if (deltaA <= 0) return 0;
  const dv = v1 - v0;
  const s = daSpan > 0 ? clamp(deltaA / daSpan, 0, 1) : 0;
  const r = (dv * s) / v0;
  if (Math.abs(r) < 1e-8 || Math.abs(dv) <= 1e-12 * v0) {
    return ((baseRunTime * deltaA) / v0) * (1 - 0.5 * r + (r * r) / 3);
  }
  return baseRunTime * (daSpan / dv) * Math.log1p(r);
}

function buildSpeedSegments(breakpoints, baseRunTime) {
  const segments = [];
  let cumT = 0;
  for (let i = 0; i < breakpoints.length - 1; i++) {
    const [a0, v0] = breakpoints[i];
    const [a1, v1] = breakpoints[i + 1];
    const da = a1 - a0;
    const dt = integrateSpeedSubsegment(baseRunTime, da, v0, v1, da);
    const t0 = cumT;
    const t1 = cumT + dt;
    segments.push({ a0, a1, da, v0, v1, t0, t1, dt });
    cumT = t1;
  }
  return { segments, totalDuration: cumT };
}

export class ChangeSpeed extends Animation {
  constructor(animation, speedInfo, opts = {}) {
    if (!isAnimation(animation)) {
      throw new TypeError('ChangeSpeed requires an Animation instance as first argument');
    }
    const safeOpts = assertPlainOptions(opts, 'ChangeSpeed');
    if (safeOpts.runTime !== undefined || safeOpts.duration !== undefined) {
      throw new RangeError(
        'ChangeSpeed duration is derived analytically from speedInfo; do not pass runTime or duration',
      );
    }
    const breakpoints = normalizeSpeedInfo(speedInfo);
    const baseRunTime = animation.getTotalDuration();
    if (!Number.isFinite(baseRunTime) || baseRunTime <= 0) {
      throw new RangeError(`ChangeSpeed requires inner animation runTime > 0, got ${baseRunTime}`);
    }
    const { segments, totalDuration } = buildSpeedSegments(breakpoints, baseRunTime);
    const affectsSpeedUpdaters = Boolean(safeOpts.affectsSpeedUpdaters ?? false);
    const explicitSuspend = safeOpts.suspendMobjectUpdating !== undefined;
    const resolvedSuspend = explicitSuspend
      ? Boolean(safeOpts.suspendMobjectUpdating)
      : (affectsSpeedUpdaters
        ? false
        : (animation instanceof AnimationGroup ? false : animation.suspendMobjectUpdating));

    super(animation.mobject, {
      ...safeOpts,
      runTime: totalDuration,
      rateFunc: safeOpts.rateFunc ?? safeOpts.ease ?? 'linear',
      remover: safeOpts.remover ?? animation.remover,
      introducer: safeOpts.introducer ?? animation.introducer,
      suspendMobjectUpdating: resolvedSuspend,
      audio: safeOpts.audio ?? animation.audio,
    });

    this.animation = animation;
    this.speedInfo = breakpoints;
    this.affectsSpeedUpdaters = affectsSpeedUpdaters;
    this._explicitSuspend = explicitSuspend;
    this._explicitRemover = safeOpts.remover !== undefined;
    this._explicitIntroducer = safeOpts.introducer !== undefined;
    this._baseRunTime = baseRunTime;
    this._segments = segments;
    this._supportsSubmobjectLag = false;
  }

  _hasDynamicDuration() {
    return typeof this.animation._hasDynamicDuration === 'function' && this.animation._hasDynamicDuration();
  }

  _resolveDynamicDuration(timeline, startTime, ctx = {}) {
    if (!this._hasDynamicDuration()) {
      return this.runTime;
    }
    this.animation._resolveDynamicDuration(timeline, startTime, ctx);
    const nextBase = this.animation.getTotalDuration();
    this._baseRunTime = nextBase;
    if (!Number.isFinite(nextBase) || nextBase <= 0) {
      this._segments = [];
      this.runTime = 0;
      return 0;
    }
    const { segments, totalDuration } = buildSpeedSegments(this.speedInfo, nextBase);
    this._segments = segments;
    this.runTime = normZero(totalDuration);
    return this.runTime;
  }

  getAllMobjects() {
    return this.animation.getAllMobjects();
  }

  /**
   * Exact analytical forward integral mapping original normalized progress alpha in [0, 1]
   * to warped elapsed time in [0, this.runTime].
   */
  timeForAlpha(alpha) {
    const ac = clamp(assertFiniteNum(alpha, 'ChangeSpeed.timeForAlpha', 'alpha'), 0, 1);
    if (ac <= 0) return 0;
    if (ac >= 1) return this.runTime;
    for (let i = 0; i < this._segments.length; i++) {
      const seg = this._segments[i];
      if (ac <= seg.a1 + 1e-12 || i === this._segments.length - 1) {
        const deltaA = clamp(ac - seg.a0, 0, seg.da);
        return clamp(
          seg.t0 + integrateSpeedSubsegment(this._baseRunTime, seg.da, seg.v0, seg.v1, deltaA),
          0,
          this.runTime,
        );
      }
    }
    return this.runTime;
  }

  /**
   * Exact analytical inverse integral mapping warped normalized time u in [0, 1]
   * to original animation normalized progress alpha in [0, 1].
   */
  warpAlpha(u) {
    const uc = clamp(assertFiniteNum(u, 'ChangeSpeed.warpAlpha', 'u'), 0, 1);
    if (uc <= 0) return 0;
    if (uc >= 1) return 1;
    const t = uc * this.runTime;
    for (let i = 0; i < this._segments.length; i++) {
      const seg = this._segments[i];
      if (t <= seg.t1 + 1e-12 || i === this._segments.length - 1) {
        const tau = clamp(t - seg.t0, 0, seg.dt);
        const dv = seg.v1 - seg.v0;
        const exponent = (dv / (this._baseRunTime * seg.da)) * tau;
        if (Math.abs(dv) <= 1e-12 * seg.v0 || Math.abs(exponent) < 1e-8) {
          const alpha = seg.a0 + ((seg.v0 / this._baseRunTime) * tau) * (1 + 0.5 * exponent + (exponent * exponent) / 6);
          return clamp(alpha, 0, 1);
        }
        const alpha = seg.a0 + (seg.da * seg.v0 * Math.expm1(exponent)) / dv;
        return clamp(alpha, 0, 1);
      }
    }
    return 1;
  }

  begin(ctx = {}) {
    super.begin(ctx);
    this.animation.begin(ctx);
    return this;
  }

  _hideBeforeStart(touched = null) {
    this.animation._hideBeforeStart(touched);
    if (this._explicitIntroducer && this.introducer) {
      for (const m of this.getAllMobjects()) {
        if (m instanceof Node && (!touched || !touched.has(m))) {
          m.visible = false;
          m.opacity = 0;
        }
      }
    }
  }

  _prepareScheduleOnTimeline(timeline, startTime, ctx) {
    this.animation._prepareScheduleOnTimeline(timeline, startTime, ctx);
    if (this._explicitIntroducer && this.introducer) {
      for (const m of this.getAllMobjects()) {
        if (m instanceof Node) {
          mountNodeIfNeeded(m, ctx);
          if (!hasEarlierOpForTarget(timeline, m, startTime)) {
            capturePreIntroPropsOnce(m);
            m.visible = false;
            m.opacity = 0;
          }
        }
      }
    }
  }

  interpolateMobject(eased, ctx) {
    const warped = this.warpAlpha(eased);
    const outerStart = typeof ctx?._groupStartTime === 'number' && Number.isFinite(ctx._groupStartTime)
      ? ctx._groupStartTime
      : 0;
    const outerMap = typeof ctx?._mapChildStart === 'function' ? ctx._mapChildStart : null;
    const mapChildStart = (innerLocalTime) => {
      const a = this._baseRunTime > 0 ? clamp(innerLocalTime / this._baseRunTime, 0, 1) : 0;
      const warpedOffset = this.timeForAlpha(a);
      return outerMap ? outerMap(warpedOffset) : (outerStart + warpedOffset);
    };
    const effSuspendOverride = this._explicitSuspend
      ? this.suspendMobjectUpdating
      : (this.affectsSpeedUpdaters ? false : ctx?._suspendOverride);

    if (this._explicitIntroducer && this.introducer && warped > 1e-6) {
      for (const m of this.getAllMobjects()) {
        if (m instanceof Node) {
          m.visible = true;
          if (m.opacity <= 0.001) m.opacity = getAuthoredOpacity(m);
        }
      }
    }

    if (this.affectsSpeedUpdaters && ctx?._inTimelineEval) {
      const effectiveWarpedTime = outerStart + warped * this._baseRunTime;
      const mobs = this.getAllMobjects();
      if (mobs.length > 0) {
        setFamilyWarpedTime(mobs, effectiveWarpedTime);
      } else {
        const roots = [];
        if (ctx.stage) {
          if (ctx.stage.root) roots.push(ctx.stage.root);
          if (ctx.stage.hud) roots.push(ctx.stage.hud);
        }
        if (ctx._timeline) {
          if (ctx._timeline._rootNodes) {
            for (const r of ctx._timeline._rootNodes) {
              if (r instanceof Node) roots.push(r);
            }
          }
          if (ctx._timeline._targets) {
            for (const t of ctx._timeline._targets) {
              if (t instanceof Node) roots.push(t);
            }
          }
        }
        if (roots.length > 0) {
          setFamilyWarpedTime(roots, effectiveWarpedTime);
        }
      }
    }

    this.animation.interpolate(warped, {
      ...(ctx || {}),
      _inTimelineEval: true,
      _groupStartTime: outerStart,
      _mapChildStart: mapChildStart,
      ...(effSuspendOverride !== undefined ? { _suspendOverride: effSuspendOverride } : {}),
    });
  }

  finish(ctx = this._ctx) {
    if (!this._started) this.begin(ctx);
    if (!ctx?._inTimelineEval) {
      this._restoreStandaloneStartState();
    }
    if (this._explicitIntroducer && this.introducer) {
      for (const m of this.getAllMobjects()) {
        if (m instanceof Node) {
          m.visible = true;
          if (m.opacity <= 0.001) m.opacity = getAuthoredOpacity(m);
        }
      }
    }
    this.animation.finish({ ...(ctx || {}), _inTimelineEval: true });
    if (this._explicitRemover && this.remover) {
      for (const m of this.getAllMobjects()) {
        if (m instanceof Node) {
          m.visible = false;
          m.opacity = 0;
        }
      }
    }
    return this;
  }

  schedule(timeline, startTime = timeline?.cursor ?? 0, ctx = {}) {
    if (!timeline || typeof timeline.action !== 'function' || typeof timeline.to !== 'function') {
      throw new TypeError(`${this.name}.schedule requires a Timeline instance`);
    }
    if (typeof startTime !== 'number' || !Number.isFinite(startTime) || startTime < 0) {
      throw new RangeError(`${this.name}.schedule startTime must be a finite number >= 0, got ${startTime}`);
    }
    const safeCtx = ctx && typeof ctx === 'object' ? ctx : {};
    if (this._hasDynamicDuration()) {
      this._resolveDynamicDuration(timeline, startTime, safeCtx);
    }
    return super.schedule(timeline, startTime, safeCtx);
  }
}

// ============================================================================
// Composition Classes: AnimationGroup, LaggedStart, LaggedStartMap, Succession
// ============================================================================

function parseAnimationGroupArgs(args, defaultLagRatio, className) {
  let rawAnims = [];
  let opts = {};

  if (args.length === 0) {
    return { animations: [], opts: { lagRatio: defaultLagRatio } };
  }

  const last = args[args.length - 1];
  const hasTrailingOpts = (
    last !== null
    && typeof last === 'object'
    && !Array.isArray(last)
    && !isAnimation(last)
    && !(last instanceof Node)
  );

  const animItems = hasTrailingOpts ? args.slice(0, -1) : args;
  if (hasTrailingOpts) {
    opts = last;
  }

  for (const item of animItems) {
    if (Array.isArray(item)) {
      for (const sub of item) {
        if (sub !== null && sub !== undefined) rawAnims.push(sub);
      }
    } else if (item !== null && item !== undefined) {
      rawAnims.push(item);
    }
  }

  for (let i = 0; i < rawAnims.length; i++) {
    if (!isAnimation(rawAnims[i])) {
      throw new TypeError(`${className} entry [${i}] must be an Animation instance`);
    }
  }

  return {
    animations: rawAnims,
    opts: { lagRatio: defaultLagRatio, ...opts },
  };
}

function computeGroupSchedule(animations, lagRatio, explicitRunTime = null) {
  if (animations.length === 0) {
    return { items: [], totalDuration: explicitRunTime ?? 0 };
  }
  const rawItems = [];
  let cursor = 0;
  let naturalTotal = 0;
  for (let i = 0; i < animations.length; i++) {
    const anim = animations[i];
    const dur = anim.getTotalDuration();
    const start = cursor;
    const end = start + dur;
    rawItems.push({ anim, start, end, duration: dur });
    if (end > naturalTotal) naturalTotal = end;
    cursor += lagRatio * dur;
  }

  if (explicitRunTime !== null && explicitRunTime !== undefined) {
    if (typeof explicitRunTime !== 'number' || !Number.isFinite(explicitRunTime) || explicitRunTime <= 0) {
      throw new RangeError(`AnimationGroup runTime must be a finite number > 0, got ${explicitRunTime}`);
    }
    if (naturalTotal > 0) {
      const scale = explicitRunTime / naturalTotal;
      for (const item of rawItems) {
        item.start *= scale;
        item.end *= scale;
        item.duration *= scale;
      }
    }
    return { items: rawItems, totalDuration: explicitRunTime };
  }

  return { items: rawItems, totalDuration: naturalTotal };
}

export class AnimationGroup extends Animation {
  constructor(...args) {
    const { animations, opts } = parseAnimationGroupArgs(args, 0, 'AnimationGroup');
    const lagRatio = opts.lagRatio ?? 0;
    if (typeof lagRatio !== 'number' || !Number.isFinite(lagRatio) || lagRatio < 0) {
      throw new RangeError(`AnimationGroup lagRatio must be finite >= 0, got ${lagRatio}`);
    }
    const explicitRunTime = opts.runTime !== undefined
      ? opts.runTime
      : (opts.duration !== undefined ? opts.duration : null);
    const { items, totalDuration } = computeGroupSchedule(animations, lagRatio, explicitRunTime);

    const hasCustomRateFunc = opts.rateFunc !== undefined || opts.ease !== undefined;
    const explicitSuspend = opts.suspendMobjectUpdating !== undefined;
    super(opts.group ?? null, {
      ...opts,
      runTime: totalDuration,
      rateFunc: hasCustomRateFunc ? (opts.rateFunc ?? opts.ease) : 'linear',
      lagRatio,
      suspendMobjectUpdating: explicitSuspend ? Boolean(opts.suspendMobjectUpdating) : false,
      _allowZeroDuration: true,
    });

    this.animations = animations;
    this.group = opts.group ?? null;
    this._scheduleItems = items;
    this._hasCustomGroupRateFunc = hasCustomRateFunc;
    this._hasExplicitRunTime = explicitRunTime !== null && explicitRunTime !== undefined;
    this._explicitRunTime = explicitRunTime;
    this._explicitSuspend = explicitSuspend;
    this._supportsSubmobjectLag = false;
  }

  _hasDynamicDuration() {
    return this.animations.some((a) => typeof a._hasDynamicDuration === 'function' && a._hasDynamicDuration());
  }

  _resolveDynamicDuration(timeline, startTime, ctx = {}) {
    if (!this._hasDynamicDuration()) {
      return this.runTime;
    }
    let cursor = 0;
    for (const anim of this.animations) {
      if (typeof anim._resolveDynamicDuration === 'function' && anim._hasDynamicDuration()) {
        anim._resolveDynamicDuration(timeline, startTime + cursor, ctx);
      }
      cursor += this.lagRatio * anim.getTotalDuration();
    }
    const { items, totalDuration } = computeGroupSchedule(
      this.animations,
      this.lagRatio,
      this._hasExplicitRunTime ? this._explicitRunTime : null,
    );
    this._scheduleItems = items;
    this.runTime = normZero(totalDuration);
    return this.runTime;
  }

  getAllMobjects() {
    const out = [];
    const seen = new Set();
    if (this.group instanceof Node) {
      seen.add(this.group);
      out.push(this.group);
    }
    for (const anim of this.animations) {
      for (const m of anim.getAllMobjects()) {
        if (m instanceof Node && !seen.has(m)) {
          seen.add(m);
          out.push(m);
        }
      }
    }
    return out;
  }

  begin(ctx = {}) {
    super.begin(ctx);
    this._groupBaseSnapshots = new Map();
    for (const anim of this.animations) {
      anim.begin(ctx);
      for (const m of anim.getAllMobjects()) {
        if (m instanceof Node && !this._groupBaseSnapshots.has(m)) {
          this._groupBaseSnapshots.set(m, captureFamilySnapshots(m));
        }
      }
    }
    return this;
  }

  _restoreGroupBaseSnapshots() {
    if (!this._groupBaseSnapshots) return;
    for (const famMap of this._groupBaseSnapshots.values()) {
      for (const [node, snap] of famMap.entries()) {
        node._applyPropSnapshot(snap);
      }
    }
  }

  _hideBeforeStart(touched = null) {
    for (const item of this._scheduleItems) {
      item.anim._hideBeforeStart(touched);
    }
    if (this.introducer) {
      for (const m of this.getAllMobjects()) {
        if (m instanceof Node && (!touched || !touched.has(m))) {
          m.visible = false;
          m.opacity = 0;
        }
      }
    }
  }

  _prepareScheduleOnTimeline(timeline, startTime, ctx) {
    for (const item of this._scheduleItems) {
      item.anim._prepareScheduleOnTimeline(timeline, startTime + item.start, ctx);
    }
    if (this.introducer) {
      for (const m of this.getAllMobjects()) {
        if (m instanceof Node) {
          mountNodeIfNeeded(m, ctx);
          if (!hasEarlierOpForTarget(timeline, m, startTime)) {
            capturePreIntroPropsOnce(m);
            m.visible = false;
            m.opacity = 0;
          }
        }
      }
    }
  }

  interpolateMobject(eased, ctx) {
    const total = this.runTime;
    if (this._scheduleItems.length === 0) return;
    const inTimeline = Boolean(ctx?._inTimelineEval);
    if (!inTimeline) {
      this._restoreGroupBaseSnapshots();
    }
    const groupStart = typeof ctx?._groupStartTime === 'number' && Number.isFinite(ctx._groupStartTime)
      ? ctx._groupStartTime
      : 0;
    const outerMap = typeof ctx?._mapChildStart === 'function' ? ctx._mapChildStart : null;
    const effSuspendOverride = this._explicitSuspend
      ? this.suspendMobjectUpdating
      : ctx?._suspendOverride;
    const tLocal = eased * total;
    const touched = new Set();

    for (const item of this._scheduleItems) {
      const childStart = outerMap ? outerMap(item.start) : (groupStart + item.start);
      const childNaturalDur = item.anim.getTotalDuration();
      const childDurScale = childNaturalDur > 0 ? (item.duration / childNaturalDur) : 1;
      const childMap = outerMap
        ? (subLocalT) => outerMap(item.start + subLocalT * childDurScale)
        : (subLocalT) => groupStart + item.start + subLocalT * childDurScale;
      const childCtx = {
        ...(ctx || {}),
        _inTimelineEval: true,
        _groupStartTime: childStart,
        _mapChildStart: childMap,
        ...(effSuspendOverride !== undefined ? { _suspendOverride: effSuspendOverride } : {}),
      };
      if (item.duration <= 0) {
        if (tLocal >= item.start - 1e-9) {
          for (const m of item.anim.getAllMobjects()) touched.add(m);
          item.anim.finish(childCtx);
        } else {
          item.anim._hideBeforeStart(touched);
        }
        continue;
      }
      if (tLocal + 1e-9 < item.start) {
        item.anim._hideBeforeStart(touched);
        continue;
      }
      for (const m of item.anim.getAllMobjects()) {
        touched.add(m);
        if (this.introducer && m instanceof Node && !item.anim.introducer) {
          m.visible = true;
          if (m.opacity <= 0.001) m.opacity = getAuthoredOpacity(m);
        }
      }
      if (tLocal >= item.end - 1e-9) {
        item.anim.finish(childCtx);
      } else {
        if (inTimeline) {
          const shouldSuspend = effSuspendOverride !== undefined
            ? Boolean(effSuspendOverride)
            : (!(item.anim instanceof AnimationGroup) && item.anim.suspendMobjectUpdating);
          if (shouldSuspend) {
            setFamilyUpdatersSuspended(item.anim.getAllMobjects(), true, childStart);
          }
        }
        const childAlpha = clamp((tLocal - item.start) / item.duration, 0, 1);
        item.anim.interpolate(childAlpha, childCtx);
      }
    }
  }

  finish(ctx = this._ctx) {
    if (!this._started) this.begin(ctx);
    if (!ctx?._inTimelineEval) {
      this._restoreGroupBaseSnapshots();
    }
    if (this.introducer) {
      for (const m of this.getAllMobjects()) {
        if (m instanceof Node) {
          m.visible = true;
          if (m.opacity <= 0.001) m.opacity = getAuthoredOpacity(m);
        }
      }
    }
    const childCtx = { ...(ctx || {}), _inTimelineEval: true };
    for (const item of this._scheduleItems) {
      item.anim.finish(childCtx);
    }
    if (this.remover) {
      for (const m of this.getAllMobjects()) {
        if (m instanceof Node) {
          m.visible = false;
          m.opacity = 0;
        }
      }
    }
    return this;
  }

  schedule(timeline, startTime = timeline?.cursor ?? 0, ctx = {}) {
    if (!timeline || typeof timeline.action !== 'function' || typeof timeline.to !== 'function') {
      throw new TypeError(`${this.name}.schedule requires a Timeline instance`);
    }
    if (typeof startTime !== 'number' || !Number.isFinite(startTime) || startTime < 0) {
      throw new RangeError(`${this.name}.schedule startTime must be a finite number >= 0, got ${startTime}`);
    }

    const safeCtx = ctx && typeof ctx === 'object' ? ctx : {};

    // If a custom group-level rateFunc, scaled explicit runTime, explicit suspendMobjectUpdating,
    // or group-level remover/introducer is specified, drive via the group's own deterministic timeline action.
    if (
      this._hasCustomGroupRateFunc
      || this._hasExplicitRunTime
      || this._explicitSuspend
      || this.remover
      || this.introducer
    ) {
      if (this._hasDynamicDuration()) {
        this._resolveDynamicDuration(timeline, startTime, safeCtx);
      }
      return super.schedule(timeline, startTime, safeCtx);
    }

    this.begin(safeCtx);
    let cursor = 0;
    let maxEnd = 0;
    for (const item of this._scheduleItems) {
      const childRes = item.anim.schedule(timeline, startTime + cursor, { ...safeCtx, advance: false });
      const dur = childRes?.duration ?? item.anim.getTotalDuration();
      item.start = normZero(cursor);
      item.duration = normZero(dur);
      item.end = normZero(cursor + dur);
      if (item.end > maxEnd) maxEnd = item.end;
      cursor += this.lagRatio * dur;
    }
    const totalDur = normZero(maxEnd);
    this.runTime = totalDur;
    const endTime = startTime + totalDur;
    if (this.audio) {
      timeline.sfx(this.audio, startTime);
    }
    if (safeCtx.advance === true) {
      timeline.cursor = Math.max(timeline.cursor, endTime);
    }
    return { startTime, endTime, duration: totalDur };
  }
}

export class LaggedStart extends AnimationGroup {
  constructor(...args) {
    const { animations, opts } = parseAnimationGroupArgs(args, 0.05, 'LaggedStart');
    super(animations, { lagRatio: 0.05, ...opts });
  }
}

export class LaggedStartMap extends LaggedStart {
  constructor(AnimationClass, mobjectOrArray, opts = {}) {
    if (typeof AnimationClass !== 'function') {
      throw new TypeError(`LaggedStartMap requires an Animation class or factory function, got ${typeof AnimationClass}`);
    }
    let items;
    if (Array.isArray(mobjectOrArray)) {
      items = [...mobjectOrArray];
    } else if (mobjectOrArray instanceof Node) {
      items = mobjectOrArray.submobjects;
    } else {
      throw new TypeError('LaggedStartMap requires a Node/Group or Array of Nodes');
    }

    const safeOpts = assertPlainOptions(opts, 'LaggedStartMap');
    const {
      lagRatio = 0.05,
      runTime,
      duration,
      rateFunc,
      ease,
      name,
      audio,
      sfx,
      group,
      childRunTime,
      ...childRest
    } = safeOpts;

    const isAnimClass = Boolean(
      AnimationClass === Animation
      || AnimationClass.prototype instanceof Animation
      || AnimationClass.prototype?.[ANIMATION_TAG],
    );

    const childOptsBase = {
      ...childRest,
      ...(childRunTime !== undefined ? { runTime: childRunTime } : {}),
    };

    const animations = items.map((item, idx) => {
      assertNode(item, 'LaggedStartMap', `items[${idx}]`);
      const anim = isAnimClass
        ? new AnimationClass(item, { ...childOptsBase })
        : AnimationClass(item, idx, { ...childOptsBase });
      if (!isAnimation(anim)) {
        throw new TypeError(`LaggedStartMap factory for item[${idx}] must return an Animation`);
      }
      return anim;
    });

    const groupOpts = { lagRatio };
    if (runTime !== undefined) groupOpts.runTime = runTime;
    if (duration !== undefined) groupOpts.duration = duration;
    if (rateFunc !== undefined) groupOpts.rateFunc = rateFunc;
    if (ease !== undefined) groupOpts.ease = ease;
    if (name !== undefined) groupOpts.name = name;
    if (audio !== undefined) groupOpts.audio = audio;
    if (sfx !== undefined) groupOpts.sfx = sfx;
    if (group !== undefined) groupOpts.group = group;

    super(animations, groupOpts);
  }
}

export class Succession extends AnimationGroup {
  constructor(...args) {
    const { animations, opts } = parseAnimationGroupArgs(args, 1, 'Succession');
    super(animations, { ...opts, lagRatio: 1 });
  }
}

// ============================================================================
// Write / Unwrite
// ============================================================================

export class Write extends Animation {
  constructor(mobject, opts = {}) {
    assertNode(mobject, 'Write');
    const safeOpts = assertPlainOptions(opts, 'Write');
    const isContainer = (
      typeof mobject.drawProgress !== 'number'
      && typeof mobject.revealProgress !== 'number'
      && mobject.children.length > 0
    );
    const strokeRatio = clamp(assertFiniteNum(safeOpts.strokeRatio ?? 0.65, 'Write', 'strokeRatio'), 0.1, 0.99);
    const reverse = Boolean(safeOpts.reverse ?? false);
    super(mobject, {
      runTime: 1.0,
      introducer: !reverse,
      remover: reverse ? (safeOpts.remover ?? true) : false,
      lagRatio: safeOpts.lagRatio ?? (isContainer ? 0.1 : 0),
      ...safeOpts,
    });
    this.strokeRatio = strokeRatio;
    this.reverse = reverse;
    this.revealMode = safeOpts.revealMode ?? 'write';
    this._targetFillOpacities = new Map();
    this._targetOpacities = new Map();
  }

  begin(ctx = {}) {
    super.begin(ctx);
    this._targetFillOpacities.clear();
    this._targetOpacities.clear();
    for (const n of this.mobject.getFamily({ includeSelf: true })) {
      this._targetOpacities.set(n, getAuthoredOpacity(n));
      if (typeof n.fillOpacity === 'number') {
        this._targetFillOpacities.set(n, getAuthoredFillOpacity(n, n.fill ? 1 : 0));
      }
    }
    return this;
  }

  _hideBeforeStart(touched = null) {
    if (this.reverse || !(this.mobject instanceof Node)) return;
    if (isDrawableContainer(this.mobject)) {
      const { leaves } = collectDrawableLeaves(this.mobject);
      for (const n of leaves) {
        if (touched && touched.has(n)) continue;
        if (typeof n.drawProgress === 'number') {
          n.drawProgress = 0;
          if (typeof n.fillOpacity === 'number') n.fillOpacity = 0;
        } else if (typeof n.revealProgress === 'number') {
          n.revealProgress = 0;
        }
        n.opacity = 0;
        n.visible = false;
      }
      if (!touched || !touched.has(this.mobject)) {
        this.mobject.visible = false;
      }
      return;
    }
    super._hideBeforeStart(touched);
  }

  _prepareScheduleOnTimeline(timeline, startTime, ctx) {
    mountNodeIfNeeded(this.mobject, ctx);
    if (this.reverse) return;
    const isContainer = isDrawableContainer(this.mobject);
    if (isContainer) {
      const { leaves, containers } = collectDrawableLeaves(this.mobject);
      let anyHasEarlier = hasEarlierOpForTarget(timeline, this.mobject, startTime);
      for (const c of containers) {
        capturePreIntroPropsOnce(c);
        if (hasEarlierOpForTarget(timeline, c, startTime)) anyHasEarlier = true;
      }
      for (const n of leaves) {
        if (hasEarlierOpForTarget(timeline, n, startTime)) {
          anyHasEarlier = true;
          continue;
        }
        capturePreIntroPropsOnce(n);
        if (typeof n.drawProgress === 'number') {
          n.drawProgress = 0;
          if (typeof n.fillOpacity === 'number') n.fillOpacity = 0;
        } else if (typeof n.revealProgress === 'number') {
          n.revealProgress = 0;
        }
        n.opacity = 0;
        n.visible = false;
      }
      if (!anyHasEarlier) {
        this.mobject.visible = false;
      }
      return;
    }
    if (!hasEarlierOpForTarget(timeline, this.mobject, startTime)) {
      const n = this.mobject;
      capturePreIntroPropsOnce(n);
      if (typeof n.drawProgress === 'number') {
        n.drawProgress = 0;
        if (typeof n.fillOpacity === 'number') n.fillOpacity = 0;
      } else if (typeof n.revealProgress === 'number') {
        n.revealProgress = 0;
      }
      n.opacity = 0;
      n.visible = false;
    }
  }

  _applyWriteToLeaf(node, u) {
    const p = this.reverse ? 1 - clamp(u, 0, 1) : clamp(u, 0, 1);
    const targetOp = this._targetOpacities.get(node) ?? getAuthoredOpacity(node);

    if (typeof node.drawProgress === 'number') {
      const targetFillOp = this._targetFillOpacities.get(node) ?? getAuthoredFillOpacity(node, node.fill ? 1 : 0);
      const hasFill = Boolean(node.fill) && targetFillOp > 1e-4;
      if (p <= 1e-4) {
        node.drawProgress = 0;
        if (typeof node.fillOpacity === 'number') node.fillOpacity = 0;
        node.opacity = 0;
        node.visible = false;
        return;
      }
      node.visible = true;
      node.opacity = targetOp;
      if (!hasFill) {
        node.drawProgress = p;
      } else if (p <= this.strokeRatio) {
        node.drawProgress = clamp(p / this.strokeRatio, 0, 1);
        node.fillOpacity = 0;
      } else {
        node.drawProgress = 1;
        const fp = clamp((p - this.strokeRatio) / (1 - this.strokeRatio), 0, 1);
        node.fillOpacity = lerp(0, targetFillOp, fp);
      }
      return;
    }

    if (typeof node.revealProgress === 'number') {
      if ('revealMode' in node && this.revealMode) {
        node.revealMode = this.revealMode;
      }
      node.revealProgress = p;
      node.visible = p > 1e-4;
      node.opacity = p <= 1e-4 ? 0 : targetOp;
      return;
    }

    node.visible = p > 1e-4;
    node.opacity = normZero(lerp(0, targetOp, p));
  }

  interpolateMobject(eased) {
    this._applyWriteToLeaf(this.mobject, eased);
  }

  interpolateSubmobject(sub, _startSub, subAlpha) {
    this._applyWriteToLeaf(sub, subAlpha);
  }

  interpolate(alpha, ctx = this._ctx) {
    if (isDrawableContainer(this.mobject)) {
      const evalCtx = ctx && typeof ctx === 'object' ? ctx : this._ctx;
      if (!this._started) this.begin(evalCtx);
      if (!evalCtx?._inTimelineEval) this._restoreStandaloneStartState();
      const clamped = clamp(assertFiniteNum(alpha, `${this.name}.interpolate`, 'alpha'), 0, 1);
      const { leaves, containers } = collectDrawableLeaves(this.mobject);
      const total = leaves.length;
      if (!this.reverse) {
        const containerActive = clamped > 1e-6;
        for (const c of containers) {
          c.visible = containerActive;
          if (containerActive && c.opacity <= 0.001) {
            c.opacity = this._targetOpacities.get(c) ?? getAuthoredOpacity(c);
          }
        }
      } else {
        const containerDone = clamped >= 1 - 1e-6 && this.remover;
        for (const c of containers) {
          c.visible = !containerDone;
        }
      }
      for (let i = 0; i < total; i++) {
        const leaf = this.reverse ? leaves[total - 1 - i] : leaves[i];
        const rawSub = this.lagRatio > 0
          ? computeSubmobjectAlpha(clamped, i, total, this.lagRatio)
          : clamped;
        const easedSub = this.rateFunc(rawSub);
        this._applyWriteToLeaf(leaf, easedSub);
      }
      return this;
    }
    return super.interpolate(alpha, ctx);
  }
}

export class Unwrite extends Write {
  constructor(mobject, opts = {}) {
    const safeOpts = assertPlainOptions(opts, 'Unwrite');
    super(mobject, {
      remover: true,
      ...safeOpts,
      reverse: true,
      introducer: false,
    });
  }
}

// ============================================================================
// Transform Family
// ============================================================================

export class Transform extends Animation {
  constructor(source, target, opts = {}) {
    assertNode(source, 'Transform', 'source');
    assertNode(target, 'Transform', 'target');
    const safeOpts = assertPlainOptions(opts, 'Transform');
    const pathArc = assertFiniteNum(safeOpts.pathArc ?? 0, 'Transform', 'pathArc');
    super(source, {
      runTime: 1.0,
      ...safeOpts,
    });
    this.source = source;
    this.target = target;
    this.pathArc = pathArc;
    this.mode = safeOpts.mode ?? 'segments';
    this._targetCopy = target.copy();
    this._alignedPair = null;
    this._supportsSubmobjectLag = false;
  }

  begin(ctx = {}) {
    super.begin(ctx);
    this._targetStartSnapshot = this.target._capturePropSnapshot();
    this._alignedPair = null;
    if (this.source instanceof VectorPath && this.target instanceof VectorPath) {
      const [alignedA, alignedB] = this.mode === 'flubber'
        ? alignContours(this.source, this.target, {})
        : alignPaths(this.source, this.target);
      this._alignedPair = {
        segsA: alignedA.segments,
        segsB: alignedB.segments,
        breaksA: alignedA.subpathBreaks,
        breaksB: alignedB.subpathBreaks,
        closedA: alignedA.closedSubpaths,
        closedB: alignedB.closedSubpaths,
      };
    }
    return this;
  }

  interpolateMobject(eased) {
    const src = this.source;
    const dst = this.target;
    const liveSnap = src._capturePropSnapshot();
    const childSnaps = src.children.map((ch) => ch._capturePropSnapshot());
    const useCachedAlign = (
      this._alignedPair
      && src instanceof VectorPath
      && dst instanceof VectorPath
      && this._startSnapshot
      && this._targetStartSnapshot
      && pathGeometryMatchesSnapshot(liveSnap, this._startSnapshot)
      && pathGeometryMatchesSnapshot(dst, this._targetStartSnapshot)
    );
    interpolateNodeToTarget(src, liveSnap, dst, eased, {
      pathArc: this.pathArc,
      mode: this.mode,
      _alignedPair: useCachedAlign ? this._alignedPair : null,
      _childFromSnaps: childSnaps,
    });
  }
}

export class ReplacementTransform extends Animation {
  constructor(source, target, opts = {}) {
    assertNode(source, 'ReplacementTransform', 'source');
    assertNode(target, 'ReplacementTransform', 'target');
    const safeOpts = assertPlainOptions(opts, 'ReplacementTransform');
    const pathArc = assertFiniteNum(safeOpts.pathArc ?? 0, 'ReplacementTransform', 'pathArc');
    super(source, {
      runTime: 1.0,
      remover: true,
      ...safeOpts,
    });
    this.source = source;
    this.target = target;
    this.pathArc = pathArc;
    this.mode = safeOpts.mode ?? 'segments';
    this.targetOpacity = safeOpts.targetOpacity !== undefined
      ? assertUnitInterval(safeOpts.targetOpacity, 'ReplacementTransform', 'targetOpacity')
      : null;
    this._dstOpacity = 1;
    this._targetStartSnapshot = null;
    this._alignedPair = null;
    this._supportsSubmobjectLag = false;
  }

  getAllMobjects() {
    return [this.source, this.target];
  }

  begin(ctx = {}) {
    super.begin(ctx);
    this._dstOpacity = this.targetOpacity ?? getAuthoredOpacity(this.target);
    this._targetStartSnapshot = this.target._capturePropSnapshot();
    this._alignedPair = null;
    if (this.source instanceof VectorPath && this.target instanceof VectorPath) {
      const [alignedA, alignedB] = this.mode === 'flubber'
        ? alignContours(this.source, this.target, {})
        : alignPaths(this.source, this.target);
      this._alignedPair = {
        segsA: alignedA.segments,
        segsB: alignedB.segments,
        breaksA: alignedA.subpathBreaks,
        breaksB: alignedB.subpathBreaks,
        closedA: alignedA.closedSubpaths,
        closedB: alignedB.closedSubpaths,
      };
    }
    return this;
  }

  _hideBeforeStart(touched = null) {
    if (this.target instanceof Node && (!touched || !touched.has(this.target))) {
      this.target.visible = false;
      this.target.opacity = 0;
    }
  }

  _prepareScheduleOnTimeline(timeline, startTime, ctx) {
    mountNodeIfNeeded(this.source, ctx);
    mountNodeIfNeeded(this.target, ctx, this.source.parent);
    if (!hasEarlierOpForTarget(timeline, this.target, startTime)) {
      capturePreIntroPropsOnce(this.target);
      this.target.visible = false;
      this.target.opacity = 0;
    }
  }

  interpolateMobject(eased, _ctx, rawAlpha) {
    const src = this.source;
    const dst = this.target;
    const liveDstOpacity = this.targetOpacity ?? (dst.opacity > 0.001 ? dst.opacity : this._dstOpacity);
    if (rawAlpha >= 1 - 1e-6) {
      src.visible = false;
      src.opacity = 0;
      dst.visible = true;
      dst.opacity = liveDstOpacity;
      return;
    }
    src.visible = true;
    dst.visible = false;
    dst.opacity = 0;

    const liveSnap = src._capturePropSnapshot();
    const childSnaps = src.children.map((ch) => ch._capturePropSnapshot());
    const targetRef = dst.copy();
    targetRef.opacity = liveDstOpacity;

    const useCachedAlign = (
      this._alignedPair
      && src instanceof VectorPath
      && dst instanceof VectorPath
      && this._startSnapshot
      && this._targetStartSnapshot
      && pathGeometryMatchesSnapshot(liveSnap, this._startSnapshot)
      && pathGeometryMatchesSnapshot(dst, this._targetStartSnapshot)
    );
    interpolateNodeToTarget(src, liveSnap, targetRef, eased, {
      pathArc: this.pathArc,
      mode: this.mode,
      _alignedPair: useCachedAlign ? this._alignedPair : null,
      _childFromSnaps: childSnaps,
    });
  }

  finish(ctx = this._ctx) {
    if (!this._started) this.begin(ctx);
    if (!ctx?._inTimelineEval) {
      this._restoreStandaloneStartState();
    }
    const finalDstOp = this.targetOpacity ?? (this.target.opacity > 0.001 ? this.target.opacity : this._dstOpacity);
    this.source.visible = false;
    this.source.opacity = 0;
    this.target.visible = true;
    this.target.opacity = finalDstOp;
    return this;
  }
}

export class TransformFromCopy extends Animation {
  constructor(source, target, opts = {}) {
    assertNode(source, 'TransformFromCopy', 'source');
    assertNode(target, 'TransformFromCopy', 'target');
    const safeOpts = assertPlainOptions(opts, 'TransformFromCopy');
    const pathArc = assertFiniteNum(safeOpts.pathArc ?? 0, 'TransformFromCopy', 'pathArc');
    super(target, {
      runTime: 1.0,
      ...safeOpts,
    });
    this.source = source;
    this.target = target;
    this.pathArc = pathArc;
    this.mode = safeOpts.mode ?? 'segments';
    this.targetOpacity = safeOpts.targetOpacity !== undefined
      ? assertUnitInterval(safeOpts.targetOpacity, 'TransformFromCopy', 'targetOpacity')
      : null;
    this.copyNode = null;
    this._dstOpacity = 1;
    this._srcOpacity = 1;
    this._srcStartSnapshot = null;
    this._targetStartSnapshot = null;
    this._alignedPair = null;
    this._supportsSubmobjectLag = false;
  }

  getAllMobjects() {
    const out = [this.target];
    if (this.copyNode) out.push(this.copyNode);
    return out;
  }

  begin(ctx = {}) {
    if (!this.copyNode) {
      this.copyNode = this.source.copy();
      this.copyNode.meta = { ...(this.copyNode.meta || {}), allowOverlap: true };
      this.copyNode.visible = false;
      this.copyNode.opacity = 0;
    }
    super.begin(ctx);
    this._dstOpacity = this.targetOpacity ?? getAuthoredOpacity(this.target);
    this._srcOpacity = getAuthoredOpacity(this.source);
    this._srcStartSnapshot = this.source._capturePropSnapshot();
    this._targetStartSnapshot = this.target._capturePropSnapshot();
    this._alignedPair = null;
    if (this.source instanceof VectorPath && this.target instanceof VectorPath) {
      const [alignedA, alignedB] = this.mode === 'flubber'
        ? alignContours(this.source, this.target, {})
        : alignPaths(this.source, this.target);
      this._alignedPair = {
        segsA: alignedA.segments,
        segsB: alignedB.segments,
        breaksA: alignedA.subpathBreaks,
        breaksB: alignedB.subpathBreaks,
        closedA: alignedA.closedSubpaths,
        closedB: alignedB.closedSubpaths,
      };
    }
    return this;
  }

  _hideBeforeStart(touched = null) {
    if (this.copyNode && (!touched || !touched.has(this.copyNode))) {
      this.copyNode.visible = false;
      this.copyNode.opacity = 0;
    }
    if (this.target instanceof Node && (!touched || !touched.has(this.target))) {
      this.target.visible = false;
      this.target.opacity = 0;
    }
  }

  _prepareScheduleOnTimeline(timeline, startTime, ctx) {
    mountNodeIfNeeded(this.target, ctx, this.source.parent);
    if (this.copyNode && !this.copyNode.parent) {
      if (this.source.parent && this.source.parent === this.target.parent) {
        this.source.parent.add(this.copyNode);
      } else {
        mountOverlayNode(this.copyNode, this.source, {}, ctx);
      }
    }
    if (this.copyNode) {
      timeline.registerTarget(this.copyNode);
      this.copyNode.visible = false;
      this.copyNode.opacity = 0;
    }
    if (!hasEarlierOpForTarget(timeline, this.target, startTime)) {
      capturePreIntroPropsOnce(this.target);
      this.target.visible = false;
      this.target.opacity = 0;
    }
  }

  interpolateMobject(eased, _ctx, rawAlpha) {
    const copy = this.copyNode;
    const dst = this.target;
    if (!copy) return;
    const liveDstOpacity = this.targetOpacity ?? (dst.opacity > 0.001 ? dst.opacity : this._dstOpacity);
    if (rawAlpha <= 1e-6) {
      copy.visible = false;
      copy.opacity = 0;
      dst.visible = false;
      dst.opacity = 0;
      return;
    }
    if (rawAlpha >= 1 - 1e-6) {
      copy.visible = false;
      copy.opacity = 0;
      dst.visible = true;
      dst.opacity = liveDstOpacity;
      return;
    }

    copy.visible = true;
    dst.visible = false;
    dst.opacity = 0;

    const srcSnap = this.source._capturePropSnapshot();
    srcSnap.opacity = this.source.opacity > 0.001 ? this.source.opacity : this._srcOpacity;
    const targetCopy = dst.copy();
    targetCopy.opacity = liveDstOpacity;
    const childSnaps = this.source.children.map((ch) => ch._capturePropSnapshot());

    const useCachedAlign = (
      this._alignedPair
      && this.source instanceof VectorPath
      && dst instanceof VectorPath
      && this._srcStartSnapshot
      && this._targetStartSnapshot
      && pathGeometryMatchesSnapshot(srcSnap, this._srcStartSnapshot)
      && pathGeometryMatchesSnapshot(dst, this._targetStartSnapshot)
    );
    interpolateNodeToTarget(copy, srcSnap, targetCopy, eased, {
      pathArc: this.pathArc,
      mode: this.mode,
      _alignedPair: useCachedAlign ? this._alignedPair : null,
      _childFromSnaps: childSnaps,
    });
  }

  finish(ctx = this._ctx) {
    if (!this._started) this.begin(ctx);
    if (!ctx?._inTimelineEval) {
      this._restoreStandaloneStartState();
    }
    const finalDstOp = this.targetOpacity ?? (this.target.opacity > 0.001 ? this.target.opacity : this._dstOpacity);
    if (this.copyNode) {
      this.copyNode.visible = false;
      this.copyNode.opacity = 0;
    }
    this.target.visible = true;
    this.target.opacity = finalDstOp;
    return this;
  }
}

export class FadeTransform extends Animation {
  constructor(source, target, opts = {}) {
    assertNode(source, 'FadeTransform', 'source');
    assertNode(target, 'FadeTransform', 'target');
    const safeOpts = assertPlainOptions(opts, 'FadeTransform');
    const pathArc = assertFiniteNum(safeOpts.pathArc ?? 0, 'FadeTransform', 'pathArc');
    super(source, {
      runTime: 1.0,
      remover: true,
      ...safeOpts,
    });
    this.source = source;
    this.target = target;
    this.pathArc = pathArc;
    this.targetOpacity = safeOpts.targetOpacity !== undefined
      ? assertUnitInterval(safeOpts.targetOpacity, 'FadeTransform', 'targetOpacity')
      : null;
    this._srcOpacity = 1;
    this._dstOpacity = 1;
    this._supportsSubmobjectLag = false;
  }

  getAllMobjects() {
    return [this.source, this.target];
  }

  begin(ctx = {}) {
    super.begin(ctx);
    this._srcOpacity = getAuthoredOpacity(this.source);
    this._dstOpacity = this.targetOpacity ?? getAuthoredOpacity(this.target);
    return this;
  }

  _hideBeforeStart(touched = null) {
    if (this.target instanceof Node && (!touched || !touched.has(this.target))) {
      this.target.visible = false;
      this.target.opacity = 0;
    }
  }

  _prepareScheduleOnTimeline(timeline, startTime, ctx) {
    mountNodeIfNeeded(this.source, ctx);
    mountNodeIfNeeded(this.target, ctx, this.source.parent);
    if (!hasEarlierOpForTarget(timeline, this.target, startTime)) {
      capturePreIntroPropsOnce(this.target);
      this.target.visible = false;
      this.target.opacity = 0;
    }
  }

  interpolateMobject(eased, _ctx, rawAlpha) {
    const src = this.source;
    const dst = this.target;
    const u = clamp(eased, 0, 1);
    const srcX = src.x;
    const srcY = src.y;
    const srcSx = src.scaleX;
    const srcSy = src.scaleY;
    const srcRot = src.rotation;
    const srcOp = src.opacity > 0.001 ? src.opacity : this._srcOpacity;

    const dstX = dst.x;
    const dstY = dst.y;
    const dstSx = dst.scaleX;
    const dstSy = dst.scaleY;
    const dstRot = dst.rotation;
    const dstOp = this._dstOpacity;

    const pos = evalChordArc(srcX, srcY, dstX, dstY, u, this.pathArc);
    src.x = normZero(pos.x);
    src.y = normZero(pos.y);
    src.scaleX = normZero(lerp(srcSx, dstSx, u));
    src.scaleY = normZero(lerp(srcSy, dstSy, u));
    src.rotation = normZero(lerp(srcRot, dstRot, u));
    src.opacity = normZero(lerp(srcOp, 0, u));
    src.visible = rawAlpha < 1 - 1e-6 && src.opacity > 1e-4;

    dst.x = normZero(pos.x);
    dst.y = normZero(pos.y);
    dst.scaleX = normZero(lerp(srcSx, dstSx, u));
    dst.scaleY = normZero(lerp(srcSy, dstSy, u));
    dst.rotation = normZero(lerp(srcRot, dstRot, u));
    dst.opacity = normZero(lerp(0, dstOp, u));
    dst.visible = rawAlpha > 1e-6 && dst.opacity > 1e-4;
  }

  finish(ctx = this._ctx) {
    if (!this._started) this.begin(ctx);
    if (!ctx?._inTimelineEval) {
      this._restoreStandaloneStartState();
    }
    this.source.visible = false;
    this.source.opacity = 0;
    this.target.visible = true;
    this.target.opacity = this._dstOpacity;
    return this;
  }
}

export class TransformMatchingShapes extends Animation {
  constructor(source, target, opts = {}) {
    if (!(source instanceof VectorPath)) {
      throw new TypeError(`TransformMatchingShapes source must be a VectorPath, got ${source?.type ?? typeof source}`);
    }
    if (!(target instanceof VectorPath)) {
      throw new TypeError(`TransformMatchingShapes target must be a VectorPath, got ${target?.type ?? typeof target}`);
    }
    const safeOpts = assertPlainOptions(opts, 'TransformMatchingShapes');
    super(source, {
      runTime: 0.9,
      remover: true,
      ...safeOpts,
    });
    this.source = source;
    this.target = target;
    this._opts = safeOpts;
    this.targetOpacity = safeOpts.targetOpacity !== undefined
      ? assertUnitInterval(safeOpts.targetOpacity, 'TransformMatchingShapes', 'targetOpacity')
      : null;
    this._evalFn = null;
    this.matchedPairs = [];
    this.unmatchedSource = [];
    this.unmatchedTarget = [];
    this._dstOpacity = 1;
    this._srcEvalSnap = null;
    this._dstEvalSnap = null;
    this._supportsSubmobjectLag = false;
  }

  getAllMobjects() {
    return [this.source, this.target];
  }

  _snapshotShapeState(node) {
    return {
      segments: deepClone(node.segments),
      subpathBreaks: Array.isArray(node.subpathBreaks) ? [...node.subpathBreaks] : [0],
      closedSubpaths: Array.isArray(node.closedSubpaths) ? [...node.closedSubpaths] : [false],
      x: node.x,
      y: node.y,
      scaleX: node.scaleX,
      scaleY: node.scaleY,
      rotation: node.rotation,
      stroke: typeof node.stroke === 'object' && node.stroke !== null ? deepClone(node.stroke) : node.stroke,
      fill: typeof node.fill === 'object' && node.fill !== null ? deepClone(node.fill) : node.fill,
      strokeWidth: node.strokeWidth,
      fillOpacity: node.fillOpacity,
    };
  }

  _shapeStateMatches(node, snap) {
    if (!snap) return false;
    if (!pathGeometryMatchesSnapshot(node, snap)) return false;
    return (
      Math.abs(node.x - snap.x) <= 1e-9
      && Math.abs(node.y - snap.y) <= 1e-9
      && Math.abs(node.scaleX - snap.scaleX) <= 1e-9
      && Math.abs(node.scaleY - snap.scaleY) <= 1e-9
      && Math.abs(node.rotation - snap.rotation) <= 1e-9
      && node.strokeWidth === snap.strokeWidth
      && node.fillOpacity === snap.fillOpacity
      && JSON.stringify(node.stroke) === JSON.stringify(snap.stroke)
      && JSON.stringify(node.fill) === JSON.stringify(snap.fill)
    );
  }

  _rebuildMatcher() {
    const savedTargetOp = this.target.opacity;
    const savedTargetVis = this.target.visible;
    const resolvedTargetOp = this.targetOpacity ?? this._dstOpacity;
    const virtualTl = {
      cursor: 0,
      tweens: [],
      actions: [],
      registerTarget() {},
      to() {},
      action: (fn) => {
        this._evalFn = fn;
      },
    };
    const res = transformMatchingShapes(virtualTl, this.source, this.target, {
      ...this._opts,
      targetOpacity: resolvedTargetOp,
      duration: this.runTime,
      hideTargetBeforeStart: false,
      sfx: false,
      advance: false,
    });
    this.target.opacity = savedTargetOp;
    this.target.visible = savedTargetVis;
    this.matchedPairs = res.matchedPairs;
    this.unmatchedSource = res.unmatchedSource;
    this.unmatchedTarget = res.unmatchedTarget;
    this._srcEvalSnap = this._snapshotShapeState(this.source);
    this._dstEvalSnap = this._snapshotShapeState(this.target);
  }

  begin(ctx = {}) {
    super.begin(ctx);
    this._dstOpacity = this.targetOpacity ?? getAuthoredOpacity(this.target);
    this._rebuildMatcher();
    return this;
  }

  _hideBeforeStart(touched = null) {
    if (this.target instanceof Node && (!touched || !touched.has(this.target))) {
      this.target.visible = false;
      this.target.opacity = 0;
    }
  }

  _prepareScheduleOnTimeline(timeline, startTime, ctx) {
    mountNodeIfNeeded(this.source, ctx);
    mountNodeIfNeeded(this.target, ctx, this.source.parent);
    if (!hasEarlierOpForTarget(timeline, this.target, startTime)) {
      capturePreIntroPropsOnce(this.target);
      this.target.visible = false;
      this.target.opacity = 0;
    }
  }

  interpolateMobject(eased, _ctx, rawAlpha) {
    if (!this._evalFn) return;
    const liveDstOp = this.targetOpacity ?? (this.target.opacity > 0.001 ? this.target.opacity : this._dstOpacity);
    if (rawAlpha >= 1 - 1e-6) {
      this.source.visible = false;
      this.source.opacity = 0;
      this.target.visible = true;
      this.target.opacity = liveDstOp;
      return;
    }
    if (
      !this._shapeStateMatches(this.source, this._srcEvalSnap)
      || !this._shapeStateMatches(this.target, this._dstEvalSnap)
    ) {
      this._rebuildMatcher();
    }
    this.source.visible = true;
    this.target.visible = false;
    this._evalFn(clamp(eased, 0, 1));
  }

  finish(ctx = this._ctx) {
    if (!this._started) this.begin(ctx);
    if (!ctx?._inTimelineEval) {
      this._restoreStandaloneStartState();
    }
    const finalDstOp = this.targetOpacity ?? (this.target.opacity > 0.001 ? this.target.opacity : this._dstOpacity);
    this.source.visible = false;
    this.source.opacity = 0;
    this.target.visible = true;
    this.target.opacity = finalDstOp;
    return this;
  }
}

export class TransformMatchingTex extends Animation {
  constructor(source, target, opts = {}) {
    let resolvedSource = source;
    let resolvedTarget = target;
    let resolvedOpts = opts;
    if (source instanceof TransformMatchingMath && target && typeof target === 'object' && !(target instanceof MathExpr)) {
      resolvedOpts = target;
      resolvedTarget = null;
    }
    const safeOpts = assertPlainOptions(resolvedOpts, 'TransformMatchingTex');
    if (
      !(resolvedSource instanceof TransformMatchingMath)
      && !(resolvedSource instanceof MathExpr)
      && typeof resolvedSource !== 'string'
    ) {
      throw new TypeError('TransformMatchingTex source must be a MathExpr, LaTeX string, or TransformMatchingMath');
    }
    if (
      !(resolvedSource instanceof TransformMatchingMath)
      && !(resolvedTarget instanceof MathExpr)
      && typeof resolvedTarget !== 'string'
    ) {
      throw new TypeError('TransformMatchingTex target must be a MathExpr or LaTeX string');
    }

    const hasSourceExpr = resolvedSource instanceof MathExpr;
    const hasTargetExpr = resolvedTarget instanceof MathExpr;
    const baseNode = resolvedSource instanceof Node ? resolvedSource : null;
    super(baseNode, {
      runTime: 0.85,
      remover: hasSourceExpr,
      ...safeOpts,
    });

    this.source = resolvedSource;
    this.target = resolvedTarget;
    this._opts = safeOpts;
    this.morphNode = resolvedSource instanceof TransformMatchingMath ? resolvedSource : null;
    this._hasSourceExpr = hasSourceExpr;
    this._hasTargetExpr = hasTargetExpr;
    this._isTwoMathExprs = hasSourceExpr && hasTargetExpr;
    this._srcOpacity = 1;
    this._dstOpacity = 1;
    this._supportsSubmobjectLag = false;
  }

  getAllMobjects() {
    const out = [];
    if (this.source instanceof Node) out.push(this.source);
    if (this.target instanceof Node) out.push(this.target);
    if (this.morphNode instanceof Node && !out.includes(this.morphNode)) out.push(this.morphNode);
    return out;
  }

  begin(ctx = {}) {
    if (this._hasSourceExpr) {
      this._srcOpacity = getAuthoredOpacity(this.source);
    }
    if (this._hasTargetExpr) {
      this._dstOpacity = getAuthoredOpacity(this.target);
    }
    if (!this.morphNode) {
      const srcExpr = this._hasSourceExpr ? this.source : null;
      const dstExpr = this._hasTargetExpr ? this.target : null;
      const refExpr = srcExpr ?? dstExpr;
      const morphOpts = {
        source: this.source,
        target: this.target,
        fontSize: this._opts.fontSize ?? refExpr?.fontSize ?? 44,
        color: this._opts.color ?? refExpr?.color ?? PALETTE.inkPure,
        keyMap: this._opts.keyMap,
        transformMismatches: this._opts.transformMismatches,
        pathArc: this._opts.pathArc,
        fadeScale: this._opts.fadeScale,
        matchByText: this._opts.matchByText,
        matchAutoGroupsById: this._opts.matchAutoGroupsById,
        autoTokenize: this._opts.autoTokenize,
        opacity: this._hasSourceExpr ? 0 : 1,
        visible: !this._hasSourceExpr,
        progress: 0,
      };
      if (this._opts.sourceOffset !== undefined) morphOpts.sourceOffset = this._opts.sourceOffset;
      if (this._opts.targetOffset !== undefined) morphOpts.targetOffset = this._opts.targetOffset;
      if (this._isTwoMathExprs) {
        if (this._opts.x !== undefined) morphOpts.x = this._opts.x;
        if (this._opts.y !== undefined) morphOpts.y = this._opts.y;
      } else {
        morphOpts.x = this._opts.x ?? refExpr?.x ?? 0;
        morphOpts.y = this._opts.y ?? refExpr?.y ?? 0;
      }
      this.morphNode = new TransformMatchingMath(morphOpts);
    }
    super.begin(ctx);
    return this;
  }

  _syncLiveMorphPositions() {
    const morph = this.morphNode;
    if (!morph) return;
    const posInMorphParent = (node) => {
      if (node.parent === morph.parent) {
        return { x: node.x, y: node.y };
      }
      const wp = node.getWorldPosition();
      return worldPointToParentLocal(morph.parent, wp.x, wp.y);
    };
    if (this._hasSourceExpr && this._hasTargetExpr) {
      if (this._opts.sourceOffset === undefined && morph._sourceExpr) {
        const sp = posInMorphParent(this.source);
        morph._sourceExpr.x = normZero(sp.x - morph.x);
        morph._sourceExpr.y = normZero(sp.y - morph.y);
      }
      if (this._opts.targetOffset === undefined && morph._targetExpr) {
        const tp = posInMorphParent(this.target);
        morph._targetExpr.x = normZero(tp.x - morph.x);
        morph._targetExpr.y = normZero(tp.y - morph.y);
      }
    } else if (this._hasSourceExpr) {
      const sp = posInMorphParent(this.source);
      if (this._opts.x === undefined) morph.x = normZero(sp.x);
      if (this._opts.y === undefined) morph.y = normZero(sp.y);
      if (this._opts.sourceOffset === undefined && morph._sourceExpr) {
        morph._sourceExpr.x = normZero(sp.x - morph.x);
        morph._sourceExpr.y = normZero(sp.y - morph.y);
      }
    } else if (this._hasTargetExpr) {
      const tp = posInMorphParent(this.target);
      if (this._opts.x === undefined) morph.x = normZero(tp.x);
      if (this._opts.y === undefined) morph.y = normZero(tp.y);
      if (this._opts.targetOffset === undefined && morph._targetExpr) {
        morph._targetExpr.x = normZero(tp.x - morph.x);
        morph._targetExpr.y = normZero(tp.y - morph.y);
      }
    }
  }

  _hideBeforeStart(touched = null) {
    if (this._hasSourceExpr && this.morphNode && (!touched || !touched.has(this.morphNode))) {
      this.morphNode.visible = false;
      this.morphNode.opacity = 0;
      this.morphNode.progress = 0;
    }
    if (this._hasTargetExpr && this.target instanceof Node && (!touched || !touched.has(this.target))) {
      this.target.visible = false;
      this.target.opacity = 0;
    }
  }

  _prepareScheduleOnTimeline(timeline, startTime, ctx) {
    if (this.source instanceof Node) mountNodeIfNeeded(this.source, ctx);
    const parentHint = this.source instanceof Node ? this.source.parent : (this.target instanceof Node ? this.target.parent : null);
    if (this.target instanceof Node) mountNodeIfNeeded(this.target, ctx, parentHint);
    if (this.morphNode) {
      mountNodeIfNeeded(this.morphNode, ctx, parentHint);
      timeline.registerTarget(this.morphNode);
      this.morphNode.progress = 0;
      if (this._hasSourceExpr) {
        this.morphNode.visible = false;
        this.morphNode.opacity = 0;
      }
    }
    if (this._hasTargetExpr && !hasEarlierOpForTarget(timeline, this.target, startTime)) {
      capturePreIntroPropsOnce(this.target);
      this.target.visible = false;
      this.target.opacity = 0;
    }
  }

  interpolateMobject(eased, _ctx, rawAlpha) {
    const morph = this.morphNode;
    if (!morph) return;
    this._syncLiveMorphPositions();
    const raw = typeof rawAlpha === 'number' ? rawAlpha : eased;
    const p = clamp(eased, 0, 1);

    if (!this._hasSourceExpr && !this._hasTargetExpr) {
      morph.visible = true;
      morph.opacity = 1;
      morph.progress = p;
      return;
    }

    if (raw <= 1e-6) {
      if (this._hasSourceExpr) {
        const liveSrcOp = this.source.visible ? this.source.opacity : (this._srcOpacity ?? 1);
        this.source.visible = true;
        this.source.opacity = liveSrcOp;
        morph.visible = false;
        morph.opacity = 0;
        morph.progress = 0;
      } else {
        morph.visible = true;
        morph.opacity = 1;
        morph.progress = 0;
      }
      if (this._hasTargetExpr) {
        this.target.visible = false;
        this.target.opacity = 0;
      }
      return;
    }

    if (raw >= 1 - 1e-6) {
      if (this._hasSourceExpr) {
        this.source.visible = false;
        this.source.opacity = 0;
      }
      if (this._hasTargetExpr) {
        const liveDstOp = this.target.opacity > 0.001 ? this.target.opacity : this._dstOpacity;
        morph.visible = false;
        morph.opacity = 0;
        morph.progress = 1;
        this.target.visible = true;
        this.target.opacity = liveDstOp;
      } else {
        morph.visible = true;
        morph.opacity = 1;
        morph.progress = 1;
      }
      return;
    }

    if (this._hasSourceExpr) {
      this.source.visible = false;
      this.source.opacity = 0;
    }
    if (this._hasTargetExpr) {
      this.target.visible = false;
      this.target.opacity = 0;
    }
    morph.visible = true;
    morph.opacity = 1;
    morph.progress = p;
  }

  finish(ctx = this._ctx) {
    if (!this._started) this.begin(ctx);
    if (!ctx?._inTimelineEval) {
      this._restoreStandaloneStartState();
    }
    this._syncLiveMorphPositions();
    if (this._hasSourceExpr) {
      this.source.visible = false;
      this.source.opacity = 0;
    }
    if (this._hasTargetExpr) {
      const liveDstOp = this.target.opacity > 0.001 ? this.target.opacity : this._dstOpacity;
      if (this.morphNode) {
        this.morphNode.visible = false;
        this.morphNode.opacity = 0;
        this.morphNode.progress = 1;
      }
      this.target.visible = true;
      this.target.opacity = liveDstOp;
    } else if (this.morphNode) {
      this.morphNode.visible = true;
      this.morphNode.opacity = 1;
      this.morphNode.progress = 1;
    }
    return this;
  }
}

// ============================================================================
// Class Wrappers for ALL `manim-animations.js` + `ShowPassingFlashAnim`
// ============================================================================

export class Create extends Animation {
  constructor(mobject, opts = {}) {
    assertNode(mobject, 'Create');
    const safeOpts = assertPlainOptions(opts, 'Create');
    super(mobject, {
      runTime: 0.85,
      rateFunc: safeOpts.rateFunc ?? safeOpts.ease ?? 'power3.inOut',
      introducer: true,
      ...safeOpts,
    });
    this.fade = safeOpts.fade !== false;
    this.targetOpacity = safeOpts.targetOpacity !== undefined
      ? assertUnitInterval(safeOpts.targetOpacity, 'Create', 'targetOpacity')
      : null;
    this.revealMode = safeOpts.revealMode ?? null;
    this._targetOpacities = new Map();
  }

  begin(ctx = {}) {
    super.begin(ctx);
    this._targetOpacities.clear();
    for (const n of this.mobject.getFamily({ includeSelf: true })) {
      this._targetOpacities.set(n, getAuthoredOpacity(n));
    }
    return this;
  }

  _hideBeforeStart(touched = null) {
    if (!(this.mobject instanceof Node)) return;
    if (isDrawableContainer(this.mobject)) {
      const { leaves } = collectDrawableLeaves(this.mobject);
      for (const n of leaves) {
        if (touched && touched.has(n)) continue;
        if (typeof n.drawProgress === 'number') n.drawProgress = 0;
        if (typeof n.revealProgress === 'number') n.revealProgress = 0;
        n.visible = false;
        if (this.fade) n.opacity = 0;
      }
      if (!touched || !touched.has(this.mobject)) {
        this.mobject.visible = false;
      }
      return;
    }
    super._hideBeforeStart(touched);
  }

  _prepareScheduleOnTimeline(timeline, startTime, ctx) {
    mountNodeIfNeeded(this.mobject, ctx);
    const isContainer = isDrawableContainer(this.mobject);
    if (isContainer) {
      const { leaves, containers } = collectDrawableLeaves(this.mobject);
      let anyHasEarlier = hasEarlierOpForTarget(timeline, this.mobject, startTime);
      for (const c of containers) {
        capturePreIntroPropsOnce(c);
        if (hasEarlierOpForTarget(timeline, c, startTime)) anyHasEarlier = true;
      }
      for (const n of leaves) {
        if (hasEarlierOpForTarget(timeline, n, startTime)) {
          anyHasEarlier = true;
          continue;
        }
        capturePreIntroPropsOnce(n);
        if (typeof n.drawProgress === 'number') n.drawProgress = 0;
        if (typeof n.revealProgress === 'number') n.revealProgress = 0;
        if (this.revealMode && 'revealMode' in n) n.revealMode = this.revealMode;
        n.visible = false;
        if (this.fade) n.opacity = 0;
      }
      if (!anyHasEarlier) {
        this.mobject.visible = false;
      }
      return;
    }
    if (!hasEarlierOpForTarget(timeline, this.mobject, startTime)) {
      const n = this.mobject;
      capturePreIntroPropsOnce(n);
      if (typeof n.drawProgress === 'number') n.drawProgress = 0;
      if (typeof n.revealProgress === 'number') n.revealProgress = 0;
      if (this.revealMode && 'revealMode' in n) n.revealMode = this.revealMode;
      n.visible = false;
      if (this.fade) n.opacity = 0;
    }
  }

  _applyCreateToNode(m, eased, dstOp) {
    const u = clamp(eased, 0, 1);
    if (typeof m.drawProgress === 'number') {
      m.drawProgress = u;
      m.visible = u > 1e-4;
      if (this.fade) m.opacity = u <= 1e-4 ? 0 : dstOp;
      return;
    }
    if (typeof m.revealProgress === 'number') {
      if (this.revealMode) m.revealMode = this.revealMode;
      m.revealProgress = u;
      m.visible = u > 1e-4;
      if (this.fade) m.opacity = u <= 1e-4 ? 0 : dstOp;
      return;
    }
    m.visible = u > 1e-4;
    m.opacity = lerp(0, dstOp, u);
  }

  interpolate(alpha, ctx = this._ctx) {
    if (isDrawableContainer(this.mobject)) {
      const evalCtx = ctx && typeof ctx === 'object' ? ctx : this._ctx;
      if (!this._started) this.begin(evalCtx);
      if (!evalCtx?._inTimelineEval) this._restoreStandaloneStartState();
      const clamped = clamp(assertFiniteNum(alpha, `${this.name}.interpolate`, 'alpha'), 0, 1);
      const { leaves, containers } = collectDrawableLeaves(this.mobject);
      const total = leaves.length;
      const active = clamped > 1e-6;
      for (const c of containers) {
        c.visible = active;
        if (active && c.opacity <= 0.001) {
          c.opacity = this._targetOpacities.get(c) ?? getAuthoredOpacity(c);
        }
      }
      for (let i = 0; i < total; i++) {
        const leaf = leaves[i];
        const rawSub = this.lagRatio > 0
          ? computeSubmobjectAlpha(clamped, i, total, this.lagRatio)
          : clamped;
        const easedSub = this.rateFunc(rawSub);
        const dstOp = this.targetOpacity ?? this._targetOpacities.get(leaf) ?? getAuthoredOpacity(leaf);
        this._applyCreateToNode(leaf, easedSub, dstOp);
      }
      return this;
    }
    return super.interpolate(alpha, ctx);
  }

  interpolateMobject(eased) {
    const dstOp = this.targetOpacity ?? this._introTargetOpacity ?? 1;
    this._applyCreateToNode(this.mobject, eased, dstOp);
  }

  interpolateSubmobject(sub, startSub, subAlpha) {
    const dstOp = this.targetOpacity ?? (startSub?.opacity > 0.001 ? startSub.opacity : getAuthoredOpacity(sub));
    this._applyCreateToNode(sub, subAlpha, dstOp);
  }
}

export class Uncreate extends Animation {
  constructor(mobject, opts = {}) {
    assertNode(mobject, 'Uncreate');
    const safeOpts = assertPlainOptions(opts, 'Uncreate');
    super(mobject, {
      runTime: 0.75,
      rateFunc: safeOpts.rateFunc ?? safeOpts.ease ?? 'power3.inOut',
      remover: true,
      ...safeOpts,
    });
  }

  _applyUncreateToNode(m, eased) {
    const u = 1 - clamp(eased, 0, 1);
    if (typeof m.drawProgress === 'number') {
      m.drawProgress = u;
      if (u <= 1e-4) {
        m.opacity = 0;
        if (this.remover) m.visible = false;
      }
      return;
    }
    if (typeof m.revealProgress === 'number') {
      m.revealProgress = u;
      if (u <= 1e-4) {
        m.opacity = 0;
        if (this.remover) m.visible = false;
      }
      return;
    }
    m.opacity = lerp(m.opacity, 0, clamp(eased, 0, 1));
    if (u <= 1e-4 && this.remover) m.visible = false;
  }

  interpolate(alpha, ctx = this._ctx) {
    if (isDrawableContainer(this.mobject)) {
      const evalCtx = ctx && typeof ctx === 'object' ? ctx : this._ctx;
      if (!this._started) this.begin(evalCtx);
      if (!evalCtx?._inTimelineEval) this._restoreStandaloneStartState();
      const clamped = clamp(assertFiniteNum(alpha, `${this.name}.interpolate`, 'alpha'), 0, 1);
      const { leaves, containers } = collectDrawableLeaves(this.mobject);
      const total = leaves.length;
      const done = clamped >= 1 - 1e-6 && this.remover;
      for (const c of containers) {
        c.visible = !done;
      }
      for (let i = 0; i < total; i++) {
        const leaf = leaves[i];
        const rawSub = this.lagRatio > 0
          ? computeSubmobjectAlpha(clamped, i, total, this.lagRatio)
          : clamped;
        const easedSub = this.rateFunc(rawSub);
        this._applyUncreateToNode(leaf, easedSub);
      }
      return this;
    }
    return super.interpolate(alpha, ctx);
  }

  interpolateMobject(eased) {
    this._applyUncreateToNode(this.mobject, eased);
  }

  interpolateSubmobject(sub, _startSub, subAlpha) {
    this._applyUncreateToNode(sub, subAlpha);
  }
}

export class DrawBorderThenFill extends Animation {
  constructor(mobject, opts = {}) {
    assertNode(mobject, 'DrawBorderThenFill');
    const safeOpts = assertPlainOptions(opts, 'DrawBorderThenFill');
    const strokeRatio = clamp(assertFiniteNum(safeOpts.strokeRatio ?? 0.55, 'DrawBorderThenFill', 'strokeRatio'), 0.1, 0.95);
    super(mobject, {
      runTime: 1.1,
      rateFunc: safeOpts.rateFunc ?? safeOpts.ease ?? 'linear',
      introducer: true,
      ...safeOpts,
    });
    this.strokeRatio = strokeRatio;
    this.targetFillOpacity = safeOpts.fillOpacity !== undefined
      ? assertUnitInterval(safeOpts.fillOpacity, 'DrawBorderThenFill', 'fillOpacity')
      : null;
    this.targetOpacity = safeOpts.targetOpacity !== undefined
      ? assertUnitInterval(safeOpts.targetOpacity, 'DrawBorderThenFill', 'targetOpacity')
      : null;
    this._capturedFillOp = 1;
    this._nodeFillOps = new Map();
    this._targetOpacities = new Map();
  }

  begin(ctx = {}) {
    super.begin(ctx);
    const rawFill = getAuthoredFillOpacity(this.mobject, 1);
    this._capturedFillOp = this.targetFillOpacity ?? (rawFill > 0.001 ? rawFill : 1);
    this._nodeFillOps.clear();
    this._targetOpacities.clear();
    for (const n of this.mobject.getFamily({ includeSelf: true })) {
      this._targetOpacities.set(n, getAuthoredOpacity(n));
      if (typeof n.fillOpacity === 'number') {
        const nf = getAuthoredFillOpacity(n, 1);
        this._nodeFillOps.set(n, this.targetFillOpacity ?? (nf > 0.001 ? nf : 1));
      }
    }
    return this;
  }

  _hideBeforeStart(touched = null) {
    if (!(this.mobject instanceof Node)) return;
    if (isDrawableContainer(this.mobject)) {
      const { leaves } = collectDrawableLeaves(this.mobject);
      for (const n of leaves) {
        if (touched && touched.has(n)) continue;
        if (typeof n.drawProgress === 'number') n.drawProgress = 0;
        if (typeof n.fillOpacity === 'number') n.fillOpacity = 0;
        n.opacity = 0;
        n.visible = false;
      }
      if (!touched || !touched.has(this.mobject)) {
        this.mobject.visible = false;
      }
      return;
    }
    super._hideBeforeStart(touched);
  }

  _prepareScheduleOnTimeline(timeline, startTime, ctx) {
    mountNodeIfNeeded(this.mobject, ctx);
    const isContainer = isDrawableContainer(this.mobject);
    if (isContainer) {
      const { leaves, containers } = collectDrawableLeaves(this.mobject);
      let anyHasEarlier = hasEarlierOpForTarget(timeline, this.mobject, startTime);
      for (const c of containers) {
        capturePreIntroPropsOnce(c);
        if (hasEarlierOpForTarget(timeline, c, startTime)) anyHasEarlier = true;
      }
      for (const n of leaves) {
        if (hasEarlierOpForTarget(timeline, n, startTime)) {
          anyHasEarlier = true;
          continue;
        }
        capturePreIntroPropsOnce(n);
        if (typeof n.drawProgress === 'number') n.drawProgress = 0;
        if (typeof n.fillOpacity === 'number') n.fillOpacity = 0;
        n.opacity = 0;
        n.visible = false;
      }
      if (!anyHasEarlier) {
        this.mobject.visible = false;
      }
      return;
    }
    if (!hasEarlierOpForTarget(timeline, this.mobject, startTime)) {
      const n = this.mobject;
      capturePreIntroPropsOnce(n);
      if (typeof n.drawProgress === 'number') n.drawProgress = 0;
      if (typeof n.fillOpacity === 'number') n.fillOpacity = 0;
      n.opacity = 0;
      n.visible = false;
    }
  }

  _applyDrawBorderToNode(m, eased, dstOp, targetFillOp) {
    const u = clamp(eased, 0, 1);
    if (u <= 1e-4) {
      m.opacity = 0;
      m.visible = false;
      if (typeof m.drawProgress === 'number') m.drawProgress = 0;
      if (typeof m.fillOpacity === 'number') m.fillOpacity = 0;
      return;
    }
    m.visible = true;
    m.opacity = dstOp;
    if (u <= this.strokeRatio) {
      const sp = u / this.strokeRatio;
      if (typeof m.drawProgress === 'number') m.drawProgress = sp;
      if (typeof m.fillOpacity === 'number') m.fillOpacity = 0;
    } else {
      const fp = (u - this.strokeRatio) / (1 - this.strokeRatio);
      if (typeof m.drawProgress === 'number') m.drawProgress = 1;
      if (typeof m.fillOpacity === 'number') m.fillOpacity = lerp(0, targetFillOp, fp);
    }
  }

  interpolate(alpha, ctx = this._ctx) {
    if (isDrawableContainer(this.mobject)) {
      const evalCtx = ctx && typeof ctx === 'object' ? ctx : this._ctx;
      if (!this._started) this.begin(evalCtx);
      if (!evalCtx?._inTimelineEval) this._restoreStandaloneStartState();
      const clamped = clamp(assertFiniteNum(alpha, `${this.name}.interpolate`, 'alpha'), 0, 1);
      const { leaves, containers } = collectDrawableLeaves(this.mobject);
      const total = leaves.length;
      const active = clamped > 1e-6;
      for (const c of containers) {
        c.visible = active;
        if (active && c.opacity <= 0.001) {
          c.opacity = this._targetOpacities.get(c) ?? getAuthoredOpacity(c);
        }
      }
      for (let i = 0; i < total; i++) {
        const leaf = leaves[i];
        const rawSub = this.lagRatio > 0
          ? computeSubmobjectAlpha(clamped, i, total, this.lagRatio)
          : clamped;
        const easedSub = this.rateFunc(rawSub);
        const dstOp = this.targetOpacity ?? this._targetOpacities.get(leaf) ?? getAuthoredOpacity(leaf);
        const fillOp = this._nodeFillOps.get(leaf) ?? this._capturedFillOp;
        this._applyDrawBorderToNode(leaf, easedSub, dstOp, fillOp);
      }
      return this;
    }
    return super.interpolate(alpha, ctx);
  }

  interpolateMobject(eased) {
    const dstOp = this.targetOpacity ?? this._introTargetOpacity ?? 1;
    this._applyDrawBorderToNode(this.mobject, eased, dstOp, this._capturedFillOp);
  }

  interpolateSubmobject(sub, startSub, subAlpha) {
    const dstOp = this.targetOpacity ?? (startSub?.opacity > 0.001 ? startSub.opacity : getAuthoredOpacity(sub));
    const fillOp = this._nodeFillOps.get(sub) ?? this._capturedFillOp;
    this._applyDrawBorderToNode(sub, subAlpha, dstOp, fillOp);
  }
}

export class GrowFromCenter extends Animation {
  constructor(mobject, opts = {}) {
    assertNode(mobject, 'GrowFromCenter');
    const safeOpts = assertPlainOptions(opts, 'GrowFromCenter');
    super(mobject, {
      runTime: 0.65,
      rateFunc: safeOpts.rateFunc ?? safeOpts.ease ?? 'back.out',
      introducer: true,
      ...safeOpts,
    });
    this.fade = safeOpts.fade !== false;
    this.targetOpacity = safeOpts.targetOpacity !== undefined
      ? assertUnitInterval(safeOpts.targetOpacity, 'GrowFromCenter', 'targetOpacity')
      : null;
  }

  _prepareScheduleOnTimeline(timeline, startTime, ctx) {
    mountNodeIfNeeded(this.mobject, ctx);
    if (!hasEarlierOpForTarget(timeline, this.mobject, startTime)) {
      capturePreIntroPropsOnce(this.mobject);
      this.mobject.visible = false;
      if (this.fade) this.mobject.opacity = 0;
    }
  }

  _applyGrowFromCenterToNode(m, eased, rawAlpha, dstOp) {
    const restSx = Math.abs(m.scaleX) > 1e-6 ? m.scaleX : 1;
    const restSy = Math.abs(m.scaleY) > 1e-6 ? m.scaleY : 1;
    m.scaleX = normZero(lerp(0, restSx, eased));
    m.scaleY = normZero(lerp(0, restSy, eased));
    m.visible = rawAlpha > 1e-6;
    if (this.fade) {
      m.opacity = normZero(lerp(0, dstOp, clamp(rawAlpha * 1.5, 0, 1)));
    }
  }

  interpolateMobject(eased, _ctx, rawAlpha) {
    const dstOp = this.targetOpacity ?? this._introTargetOpacity ?? 1;
    const raw = typeof rawAlpha === 'number' ? rawAlpha : eased;
    this._applyGrowFromCenterToNode(this.mobject, eased, raw, dstOp);
  }

  interpolateSubmobject(sub, startSub, subAlpha, _ctx, rawSubAlpha = subAlpha) {
    const dstOp = this.targetOpacity ?? (startSub?.opacity > 0.001 ? startSub.opacity : getAuthoredOpacity(sub));
    this._applyGrowFromCenterToNode(sub, subAlpha, rawSubAlpha, dstOp);
  }
}

export class GrowFromPoint extends Animation {
  constructor(mobject, point, opts = {}) {
    assertNode(mobject, 'GrowFromPoint');
    const safeOpts = assertPlainOptions(opts, 'GrowFromPoint');
    const rawOrigin = resolveTargetCenter(point, 'GrowFromPoint');
    super(mobject, {
      runTime: 0.7,
      rateFunc: safeOpts.rateFunc ?? safeOpts.ease ?? 'power3.out',
      introducer: true,
      ...safeOpts,
    });
    this.point = point;
    this._rawPoint = point;
    this._staticOrigin = point instanceof Node ? null : { x: rawOrigin.x, y: rawOrigin.y };
    this._origin = point instanceof Node
      ? worldPointToParentLocal(mobject.parent, rawOrigin.x, rawOrigin.y)
      : { x: rawOrigin.x, y: rawOrigin.y };
    this.fade = safeOpts.fade !== false;
    this.targetOpacity = safeOpts.targetOpacity !== undefined
      ? assertUnitInterval(safeOpts.targetOpacity, 'GrowFromPoint', 'targetOpacity')
      : null;
  }

  _resolveOriginForNode(m) {
    if (this._rawPoint instanceof Node) {
      const cur = resolveTargetCenter(this._rawPoint, 'GrowFromPoint');
      return worldPointToParentLocal(m.parent, cur.x, cur.y);
    }
    return this._staticOrigin;
  }

  _prepareScheduleOnTimeline(timeline, startTime, ctx) {
    mountNodeIfNeeded(this.mobject, ctx);
    if (!hasEarlierOpForTarget(timeline, this.mobject, startTime)) {
      capturePreIntroPropsOnce(this.mobject);
      this.mobject.visible = false;
      if (this.fade) this.mobject.opacity = 0;
    }
  }

  _applyGrowFromPointToNode(m, eased, rawAlpha, dstOp) {
    const origin = this._resolveOriginForNode(m);
    const restX = m.x;
    const restY = m.y;
    const restSx = Math.abs(m.scaleX) > 1e-6 ? m.scaleX : 1;
    const restSy = Math.abs(m.scaleY) > 1e-6 ? m.scaleY : 1;
    m.x = normZero(lerp(origin.x, restX, eased));
    m.y = normZero(lerp(origin.y, restY, eased));
    m.scaleX = normZero(lerp(0, restSx, eased));
    m.scaleY = normZero(lerp(0, restSy, eased));
    m.visible = rawAlpha > 1e-6;
    if (this.fade) {
      m.opacity = normZero(lerp(0, dstOp, clamp(rawAlpha * 1.5, 0, 1)));
    }
  }

  interpolateMobject(eased, _ctx, rawAlpha) {
    const dstOp = this.targetOpacity ?? this._introTargetOpacity ?? 1;
    const raw = typeof rawAlpha === 'number' ? rawAlpha : eased;
    this._applyGrowFromPointToNode(this.mobject, eased, raw, dstOp);
  }

  interpolateSubmobject(sub, startSub, subAlpha, _ctx, rawSubAlpha = subAlpha) {
    const dstOp = this.targetOpacity ?? (startSub?.opacity > 0.001 ? startSub.opacity : getAuthoredOpacity(sub));
    this._applyGrowFromPointToNode(sub, subAlpha, rawSubAlpha, dstOp);
  }
}

export class GrowFromEdge extends GrowFromPoint {
  constructor(mobject, edge = 'bottom', opts = {}) {
    assertNode(mobject, 'GrowFromEdge');
    const norm = typeof edge === 'string' ? edge.toLowerCase() : '';
    const map = { left: 'left', right: 'right', top: 'top', up: 'top', bottom: 'bottom', down: 'bottom' };
    const dir = map[norm];
    if (!dir) {
      throw new RangeError(`GrowFromEdge edge must be 'left', 'right', 'top', or 'bottom', got "${edge}"`);
    }
    super(mobject, { x: mobject.x, y: mobject.y }, opts);
    this.edge = dir;
  }

  _resolveOriginForNode(m) {
    const lb = m.getLocalBounds();
    const mat = m.getLocalMatrix();
    const corners = [
      transformPoint(mat, lb.x, lb.y),
      transformPoint(mat, lb.x + lb.width, lb.y),
      transformPoint(mat, lb.x + lb.width, lb.y + lb.height),
      transformPoint(mat, lb.x, lb.y + lb.height),
    ];
    const minX = Math.min(...corners.map((c) => c.x));
    const maxX = Math.max(...corners.map((c) => c.x));
    const minY = Math.min(...corners.map((c) => c.y));
    const maxY = Math.max(...corners.map((c) => c.y));
    let px = (minX + maxX) * 0.5;
    let py = (minY + maxY) * 0.5;
    if (this.edge === 'left') px = minX;
    else if (this.edge === 'right') px = maxX;
    else if (this.edge === 'top') py = minY;
    else if (this.edge === 'bottom') py = maxY;
    return { x: normZero(px), y: normZero(py) };
  }
}

export class GrowArrow extends Animation {
  constructor(arrowNode, opts = {}) {
    assertNode(arrowNode, 'GrowArrow', 'arrowNode');
    const safeOpts = assertPlainOptions(opts, 'GrowArrow');
    super(arrowNode, {
      runTime: 0.65,
      rateFunc: safeOpts.rateFunc ?? safeOpts.ease ?? 'power3.out',
      introducer: true,
      ...safeOpts,
    });
    this.fade = safeOpts.fade !== false;
    this.targetOpacity = safeOpts.targetOpacity !== undefined
      ? assertUnitInterval(safeOpts.targetOpacity, 'GrowArrow', 'targetOpacity')
      : null;
    this._fallbackEdgeAnim = typeof arrowNode.drawProgress === 'number'
      ? null
      : new GrowFromEdge(arrowNode, 'left', safeOpts);
    this._supportsSubmobjectLag = false;
  }

  begin(ctx = {}) {
    super.begin(ctx);
    this._fallbackEdgeAnim?.begin(ctx);
    return this;
  }

  _prepareScheduleOnTimeline(timeline, startTime, ctx) {
    if (this._fallbackEdgeAnim) {
      this._fallbackEdgeAnim._prepareScheduleOnTimeline(timeline, startTime, ctx);
      return;
    }
    mountNodeIfNeeded(this.mobject, ctx);
    if (!hasEarlierOpForTarget(timeline, this.mobject, startTime)) {
      capturePreIntroPropsOnce(this.mobject);
      this.mobject.drawProgress = 0;
      this.mobject.visible = false;
      if (this.fade) this.mobject.opacity = 0;
    }
  }

  interpolateMobject(eased, ctx, rawAlpha) {
    if (this._fallbackEdgeAnim) {
      this._fallbackEdgeAnim.interpolateMobject(eased, ctx, rawAlpha);
      return;
    }
    const u = clamp(eased, 0, 1);
    const dstOp = this.targetOpacity ?? this._introTargetOpacity ?? 1;
    this.mobject.drawProgress = u;
    this.mobject.visible = u > 1e-4;
    if (this.fade) this.mobject.opacity = u <= 1e-4 ? 0 : dstOp;
  }
}

export class SpinInFromNothing extends Animation {
  constructor(mobject, opts = {}) {
    assertNode(mobject, 'SpinInFromNothing');
    const safeOpts = assertPlainOptions(opts, 'SpinInFromNothing');
    const angle = assertFiniteNum(safeOpts.angle ?? Math.PI * 0.5, 'SpinInFromNothing', 'angle');
    super(mobject, {
      runTime: 0.75,
      rateFunc: safeOpts.rateFunc ?? safeOpts.ease ?? 'power3.out',
      introducer: true,
      ...safeOpts,
    });
    this.angle = angle;
    this.targetOpacity = safeOpts.targetOpacity !== undefined
      ? assertUnitInterval(safeOpts.targetOpacity, 'SpinInFromNothing', 'targetOpacity')
      : null;
  }

  _prepareScheduleOnTimeline(timeline, startTime, ctx) {
    mountNodeIfNeeded(this.mobject, ctx);
    if (!hasEarlierOpForTarget(timeline, this.mobject, startTime)) {
      capturePreIntroPropsOnce(this.mobject);
      this.mobject.visible = false;
      this.mobject.opacity = 0;
    }
  }

  _applySpinInToNode(m, eased, rawAlpha, dstOp) {
    const restSx = Math.abs(m.scaleX) > 1e-6 ? m.scaleX : 1;
    const restSy = Math.abs(m.scaleY) > 1e-6 ? m.scaleY : 1;
    const restRot = m.rotation;
    m.scaleX = normZero(lerp(0, restSx, eased));
    m.scaleY = normZero(lerp(0, restSy, eased));
    m.rotation = normZero(lerp(restRot - this.angle, restRot, eased));
    m.opacity = normZero(lerp(0, dstOp, clamp(eased, 0, 1)));
    m.visible = rawAlpha > 1e-6;
  }

  interpolateMobject(eased, _ctx, rawAlpha) {
    const dstOp = this.targetOpacity ?? this._introTargetOpacity ?? 1;
    const raw = typeof rawAlpha === 'number' ? rawAlpha : eased;
    this._applySpinInToNode(this.mobject, eased, raw, dstOp);
  }

  interpolateSubmobject(sub, startSub, subAlpha, _ctx, rawSubAlpha = subAlpha) {
    const dstOp = this.targetOpacity ?? (startSub?.opacity > 0.001 ? startSub.opacity : getAuthoredOpacity(sub));
    this._applySpinInToNode(sub, subAlpha, rawSubAlpha, dstOp);
  }
}

export class SpiralIn extends Animation {
  constructor(nodesOrGroup, opts = {}) {
    const nodes = Array.isArray(nodesOrGroup)
      ? [...nodesOrGroup]
      : (nodesOrGroup instanceof Node && Array.isArray(nodesOrGroup.children) ? [...nodesOrGroup.children] : null);
    if (!nodes) {
      throw new TypeError('SpiralIn requires an Array of Nodes or a Group');
    }
    for (let i = 0; i < nodes.length; i++) {
      assertNode(nodes[i], 'SpiralIn', `nodes[${i}]`);
    }
    const safeOpts = assertPlainOptions(opts, 'SpiralIn');
    const radius = assertFiniteNum(safeOpts.radius ?? 260, 'SpiralIn', 'radius');
    const rotations = assertFiniteNum(safeOpts.rotations ?? 0.5, 'SpiralIn', 'rotations');
    super(nodesOrGroup instanceof Node ? nodesOrGroup : null, {
      runTime: 1.0,
      rateFunc: safeOpts.rateFunc ?? safeOpts.ease ?? 'power3.out',
      introducer: true,
      ...safeOpts,
    });
    this.nodes = nodes;
    this.radius = radius;
    this.rotations = rotations;
    this._targetOps = [];
    this._supportsSubmobjectLag = false;
  }

  getAllMobjects() {
    const out = [];
    if (this.mobject instanceof Node) out.push(this.mobject);
    for (const n of this.nodes) {
      if (!out.includes(n)) out.push(n);
    }
    return out;
  }

  begin(ctx = {}) {
    super.begin(ctx);
    this._targetOps = this.nodes.map((n) => getAuthoredOpacity(n));
    return this;
  }

  _hideBeforeStart(touched = null) {
    for (const n of this.nodes) {
      if (!touched || !touched.has(n)) {
        n.visible = false;
        n.opacity = 0;
      }
    }
  }

  _prepareScheduleOnTimeline(timeline, startTime, ctx) {
    if (this.mobject instanceof Node) mountNodeIfNeeded(this.mobject, ctx);
    for (const n of this.nodes) {
      mountNodeIfNeeded(n, ctx);
      if (!hasEarlierOpForTarget(timeline, n, startTime)) {
        capturePreIntroPropsOnce(n);
        n.visible = false;
        n.opacity = 0;
      }
    }
  }

  interpolateMobject(eased, _ctx, rawAlpha) {
    const u = clamp(eased, 0, 1);
    const raw = typeof rawAlpha === 'number' ? rawAlpha : eased;
    const r = this.radius * (1 - u);
    const spin = this.rotations * TWO_PI * (1 - u);
    const count = Math.max(1, this.nodes.length);
    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i];
      const baseAngle = (i / count) * TWO_PI;
      const a = baseAngle + spin;
      const restSx = Math.abs(n.scaleX) > 1e-6 ? n.scaleX : 1;
      const restSy = Math.abs(n.scaleY) > 1e-6 ? n.scaleY : 1;
      const targetOp = this._targetOps[i] ?? 1;
      n.x = normZero(n.x + Math.cos(a) * r);
      n.y = normZero(n.y + Math.sin(a) * r);
      n.scaleX = normZero(lerp(0, restSx, u));
      n.scaleY = normZero(lerp(0, restSy, u));
      n.opacity = normZero(lerp(0, targetOp, clamp(u * 1.5, 0, 1)));
      n.visible = raw > 1e-6;
    }
  }
}

export class ShrinkToCenter extends Animation {
  constructor(mobject, opts = {}) {
    assertNode(mobject, 'ShrinkToCenter');
    const safeOpts = assertPlainOptions(opts, 'ShrinkToCenter');
    super(mobject, {
      runTime: 0.55,
      rateFunc: safeOpts.rateFunc ?? safeOpts.ease ?? 'power3.in',
      remover: true,
      ...safeOpts,
    });
  }

  _applyShrinkToNode(m, eased, rawAlpha) {
    m.scaleX = normZero(lerp(m.scaleX, 0, eased));
    m.scaleY = normZero(lerp(m.scaleY, 0, eased));
    m.opacity = normZero(clamp(lerp(m.opacity, 0, eased), 0, 1));
    if (rawAlpha >= 1 - 1e-6 && this.remover) {
      m.visible = false;
      m.opacity = 0;
    }
  }

  interpolateMobject(eased, _ctx, rawAlpha) {
    const raw = typeof rawAlpha === 'number' ? rawAlpha : eased;
    this._applyShrinkToNode(this.mobject, eased, raw);
  }

  interpolateSubmobject(sub, _startSub, subAlpha, _ctx, rawSubAlpha = subAlpha) {
    this._applyShrinkToNode(sub, subAlpha, rawSubAlpha);
  }
}

export class AddTextLetterByLetter extends Animation {
  constructor(textNode, opts = {}) {
    assertNode(textNode, 'AddTextLetterByLetter', 'textNode');
    if (typeof textNode.text !== 'string') {
      throw new TypeError('AddTextLetterByLetter requires a node with a string "text" property');
    }
    const safeOpts = assertPlainOptions(opts, 'AddTextLetterByLetter');
    const fullText = getAuthoredText(textNode).normalize('NFC');
    const graphemes = Array.from(GRAPHEME_SEGMENTER.segment(fullText), (s) => s.segment);
    const timePerChar = safeOpts.timePerChar ?? 0.04;
    if (typeof timePerChar !== 'number' || !Number.isFinite(timePerChar) || timePerChar <= 0) {
      throw new RangeError(`AddTextLetterByLetter timePerChar must be > 0, got ${timePerChar}`);
    }
    const runTime = safeOpts.runTime ?? safeOpts.duration ?? Math.max(0.25, graphemes.length * timePerChar);
    super(textNode, {
      rateFunc: safeOpts.rateFunc ?? safeOpts.ease ?? 'linear',
      introducer: true,
      ...safeOpts,
      runTime,
    });
    this.fullText = fullText;
    this.graphemes = graphemes;
    this._supportsSubmobjectLag = false;
  }

  _prepareScheduleOnTimeline(timeline, startTime, ctx) {
    mountNodeIfNeeded(this.mobject, ctx);
    if (!hasEarlierOpForTarget(timeline, this.mobject, startTime)) {
      capturePreIntroPropsOnce(this.mobject);
      this.mobject.text = '';
      if (typeof this.mobject.invalidateBounds === 'function') this.mobject.invalidateBounds();
    }
  }

  interpolateMobject(eased) {
    const u = clamp(eased, 0, 1);
    const count = u >= 1 - 1e-6 ? this.graphemes.length : Math.floor(u * this.graphemes.length);
    const next = count >= this.graphemes.length ? this.fullText : this.graphemes.slice(0, count).join('');
    this.mobject.visible = true;
    if (this.mobject.opacity <= 0.001) this.mobject.opacity = this._introTargetOpacity ?? 1;
    if (this.mobject.text !== next) {
      this.mobject.text = next;
      if (typeof this.mobject.invalidateBounds === 'function') this.mobject.invalidateBounds();
    }
  }
}

export class ShowIncreasingSubsets extends Animation {
  constructor(groupOrNodes, opts = {}) {
    const nodes = Array.isArray(groupOrNodes)
      ? [...groupOrNodes]
      : (groupOrNodes instanceof Node && Array.isArray(groupOrNodes.children) ? [...groupOrNodes.children] : null);
    if (!nodes) {
      throw new TypeError('ShowIncreasingSubsets requires an Array of Nodes or a Group');
    }
    for (let i = 0; i < nodes.length; i++) {
      assertNode(nodes[i], 'ShowIncreasingSubsets', `nodes[${i}]`);
    }
    const safeOpts = assertPlainOptions(opts, 'ShowIncreasingSubsets');
    super(groupOrNodes instanceof Node ? groupOrNodes : null, {
      runTime: 1.0,
      rateFunc: safeOpts.rateFunc ?? safeOpts.ease ?? 'linear',
      introducer: true,
      ...safeOpts,
    });
    this.nodes = nodes;
    this._targetOps = [];
    this._supportsSubmobjectLag = false;
  }

  getAllMobjects() {
    const out = [];
    if (this.mobject instanceof Node) out.push(this.mobject);
    for (const n of this.nodes) {
      if (!out.includes(n)) out.push(n);
    }
    return out;
  }

  begin(ctx = {}) {
    super.begin(ctx);
    this._targetOps = this.nodes.map((n) => getAuthoredOpacity(n));
    return this;
  }

  _hideBeforeStart(touched = null) {
    for (const n of this.nodes) {
      if (!touched || !touched.has(n)) {
        n.opacity = 0;
        n.visible = false;
      }
    }
  }

  _prepareScheduleOnTimeline(timeline, startTime, ctx) {
    if (this.mobject instanceof Node) mountNodeIfNeeded(this.mobject, ctx);
    for (const n of this.nodes) {
      mountNodeIfNeeded(n, ctx);
      if (!hasEarlierOpForTarget(timeline, n, startTime)) {
        capturePreIntroPropsOnce(n);
        n.opacity = 0;
        n.visible = false;
      }
    }
  }

  interpolateMobject(eased) {
    const u = clamp(eased, 0, 1);
    const visibleCount = u >= 1 - 1e-6 ? this.nodes.length : Math.floor(u * this.nodes.length);
    for (let i = 0; i < this.nodes.length; i++) {
      const show = i < visibleCount;
      this.nodes[i].visible = show;
      this.nodes[i].opacity = show ? (this._targetOps[i] ?? 1) : 0;
    }
  }
}

export class Indicate extends Animation {
  constructor(mobject, opts = {}) {
    assertNode(mobject, 'Indicate');
    const safeOpts = assertPlainOptions(opts, 'Indicate');
    const scaleFactor = assertFiniteNum(safeOpts.scaleFactor ?? 1.2, 'Indicate', 'scaleFactor');
    super(mobject, {
      runTime: 0.7,
      rateFunc: safeOpts.rateFunc ?? safeOpts.ease ?? 'linear',
      ...safeOpts,
    });
    this.scaleFactor = scaleFactor;
    this.color = safeOpts.color ?? PALETTE.accentAmber;
    this._supportsSubmobjectLag = false;
  }

  interpolateMobject(eased) {
    const node = this.mobject;
    const env = thereAndBack(clamp(eased, 0, 1));
    const mul = lerp(1, this.scaleFactor, env);
    node.scaleX = normZero(node.scaleX * mul);
    node.scaleY = normZero(node.scaleY * mul);
    if (this.color && env > 1e-6) {
      const hasColor = typeof node.color === 'string' || isGradientDescriptor(node.color);
      const hasStroke = typeof node.stroke === 'string' || isGradientDescriptor(node.stroke);
      const hasFill = typeof node.fill === 'string' || isGradientDescriptor(node.fill);
      if (hasColor) node.color = blendPaint(node.color, this.color, env);
      if (hasStroke) node.stroke = blendPaint(node.stroke, this.color, env);
      if (hasFill && (hasColor || !hasStroke)) node.fill = blendPaint(node.fill, this.color, env);
    }
    node._syncDynamicDomStyles?.();
  }
}

export class Circumscribe extends Animation {
  constructor(mobject, opts = {}) {
    assertNode(mobject, 'Circumscribe');
    const safeOpts = assertPlainOptions(opts, 'Circumscribe');
    super(mobject, {
      runTime: 0.9,
      rateFunc: safeOpts.rateFunc ?? safeOpts.ease ?? 'linear',
      ...safeOpts,
    });
    this._opts = safeOpts;
    this.ring = null;
    this._supportsSubmobjectLag = false;
  }

  getAllMobjects() {
    const out = [this.mobject];
    if (this.ring) out.push(this.ring);
    return out;
  }

  begin(ctx = {}) {
    if (!this.ring) {
      const wb = this.mobject.getWorldBounds();
      this.ring = new CircumscribeRing({
        x: wb.x + wb.width * 0.5,
        y: wb.y + wb.height * 0.5,
        width: Math.max(20, wb.width),
        height: Math.max(20, wb.height),
        buff: this._opts.buff ?? 14,
        shape: this._opts.shape ?? 'rect',
        color: this._opts.color ?? PALETTE.accentAmber,
        strokeWidth: this._opts.strokeWidth ?? 3,
        cornerRadius: this._opts.cornerRadius ?? 8,
        fadeOut: this._opts.fadeOut ?? true,
        opacity: 0,
        visible: false,
        progress: 0,
      });
    }
    super.begin(ctx);
    return this;
  }

  _hideBeforeStart(touched = null) {
    if (this.ring && (!touched || !touched.has(this.ring))) {
      this.ring.visible = false;
      this.ring.opacity = 0;
      this.ring.progress = 0;
    }
  }

  _prepareScheduleOnTimeline(timeline, _startTime, ctx) {
    mountOverlayNode(this.ring, this.mobject, this._opts, ctx);
    const local = worldBoundsToParentLocal(this.ring.parent, this.mobject.getWorldBounds());
    this.ring.x = local.x;
    this.ring.y = local.y;
    this.ring.width = Math.max(20, local.width);
    this.ring.height = Math.max(20, local.height);
    timeline.registerTarget(this.ring);
  }

  interpolateMobject(eased, _ctx, rawAlpha) {
    const ring = this.ring;
    if (!ring) return;
    const raw = typeof rawAlpha === 'number' ? rawAlpha : eased;
    const p = clamp(eased, 0, 1);
    const local = worldBoundsToParentLocal(ring.parent, this.mobject.getWorldBounds());
    ring.x = local.x;
    ring.y = local.y;
    ring.width = Math.max(20, local.width);
    ring.height = Math.max(20, local.height);
    const active = ring.fadeOut ? (raw > 1e-5 && raw < 1 - 1e-5) : (raw > 1e-5);
    ring.visible = active;
    ring.opacity = active ? 1 : 0;
    ring.progress = p;
  }
}

export class Wiggle extends Animation {
  constructor(mobject, opts = {}) {
    assertNode(mobject, 'Wiggle');
    const safeOpts = assertPlainOptions(opts, 'Wiggle');
    const scaleValue = assertFiniteNum(safeOpts.scaleValue ?? 1.1, 'Wiggle', 'scaleValue');
    const rotationAngle = assertFiniteNum(safeOpts.rotationAngle ?? 0.06 * Math.PI, 'Wiggle', 'rotationAngle');
    const nWiggles = assertFiniteNum(safeOpts.nWiggles ?? 6, 'Wiggle', 'nWiggles');
    if (nWiggles <= 0) {
      throw new RangeError(`Wiggle nWiggles must be > 0, got ${nWiggles}`);
    }
    super(mobject, {
      runTime: 0.8,
      rateFunc: safeOpts.rateFunc ?? safeOpts.ease ?? 'linear',
      ...safeOpts,
    });
    this.scaleValue = scaleValue;
    this.rotationAngle = rotationAngle;
    this.nWiggles = nWiggles;
    this._supportsSubmobjectLag = false;
  }

  interpolateMobject(eased) {
    const u = clamp(eased, 0, 1);
    const s = lerp(1, this.scaleValue, thereAndBack(u));
    this.mobject.scaleX = normZero(this.mobject.scaleX * s);
    this.mobject.scaleY = normZero(this.mobject.scaleY * s);
    this.mobject.rotation = normZero(this.mobject.rotation + this.rotationAngle * wiggleRate(u, this.nWiggles));
  }
}

export class FocusOn extends Animation {
  constructor(targetOrPoint, opts = {}) {
    const center = resolveTargetCenter(targetOrPoint, 'FocusOn');
    const safeOpts = assertPlainOptions(opts, 'FocusOn');
    super(targetOrPoint instanceof Node ? targetOrPoint : null, {
      runTime: 0.65,
      rateFunc: safeOpts.rateFunc ?? safeOpts.ease ?? 'power3.in',
      ...safeOpts,
    });
    this.targetOrPoint = targetOrPoint;
    this._center = center;
    this._opts = safeOpts;
    this.ring = null;
    this._supportsSubmobjectLag = false;
  }

  getAllMobjects() {
    const out = [];
    if (this.ring) out.push(this.ring);
    return out;
  }

  begin(ctx = {}) {
    if (!this.ring) {
      this.ring = new FocusRing({
        x: this._center.x,
        y: this._center.y,
        startRadius: this._opts.startRadius ?? 260,
        endRadius: this._opts.endRadius ?? 6,
        color: this._opts.color ?? PALETTE.accentSlate,
        strokeWidth: this._opts.strokeWidth ?? 2.5,
        fillOpacity: this._opts.fillOpacity ?? 0.16,
        opacity: 0,
        visible: false,
        progress: 0,
      });
    }
    super.begin(ctx);
    return this;
  }

  _hideBeforeStart(touched = null) {
    if (this.ring && (!touched || !touched.has(this.ring))) {
      this.ring.visible = false;
      this.ring.opacity = 0;
      this.ring.progress = 0;
    }
  }

  _prepareScheduleOnTimeline(timeline, _startTime, ctx) {
    mountOverlayNode(this.ring, this.targetOrPoint, this._opts, ctx);
    const local = worldPointToParentLocal(this.ring.parent, this._center.x, this._center.y);
    this.ring.x = local.x;
    this.ring.y = local.y;
    timeline.registerTarget(this.ring);
  }

  interpolateMobject(eased, _ctx, rawAlpha) {
    const ring = this.ring;
    if (!ring) return;
    if (this.targetOrPoint instanceof Node) {
      const cur = resolveTargetCenter(this.targetOrPoint, 'FocusOn');
      const local = worldPointToParentLocal(ring.parent, cur.x, cur.y);
      ring.x = local.x;
      ring.y = local.y;
    }
    const raw = typeof rawAlpha === 'number' ? rawAlpha : eased;
    const p = clamp(eased, 0, 1);
    const active = raw > 1e-5 && raw < 1 - 1e-5;
    ring.visible = active;
    ring.opacity = active ? 1 : 0;
    ring.progress = p;
  }
}

export class Flash extends Animation {
  constructor(targetOrPoint, opts = {}) {
    const center = resolveTargetCenter(targetOrPoint, 'Flash');
    const safeOpts = assertPlainOptions(opts, 'Flash');
    super(targetOrPoint instanceof Node ? targetOrPoint : null, {
      runTime: 0.55,
      rateFunc: safeOpts.rateFunc ?? safeOpts.ease ?? 'power2.out',
      ...safeOpts,
    });
    this.targetOrPoint = targetOrPoint;
    this._center = center;
    this._opts = safeOpts;
    this.burst = null;
    this._supportsSubmobjectLag = false;
  }

  getAllMobjects() {
    return this.burst ? [this.burst] : [];
  }

  begin(ctx = {}) {
    if (!this.burst) {
      this.burst = new FlashBurst({
        x: this._center.x,
        y: this._center.y,
        numLines: this._opts.numLines ?? 12,
        lineLength: this._opts.lineLength ?? 28,
        flashRadius: this._opts.flashRadius ?? 52,
        color: this._opts.color ?? PALETTE.accentAmber,
        strokeWidth: this._opts.strokeWidth ?? 2.5,
        opacity: 0,
        visible: false,
        progress: 0,
      });
    }
    super.begin(ctx);
    return this;
  }

  _hideBeforeStart(touched = null) {
    if (this.burst && (!touched || !touched.has(this.burst))) {
      this.burst.visible = false;
      this.burst.opacity = 0;
      this.burst.progress = 0;
    }
  }

  _prepareScheduleOnTimeline(timeline, _startTime, ctx) {
    mountOverlayNode(this.burst, this.targetOrPoint, this._opts, ctx);
    const local = worldPointToParentLocal(this.burst.parent, this._center.x, this._center.y);
    this.burst.x = local.x;
    this.burst.y = local.y;
    timeline.registerTarget(this.burst);
  }

  interpolateMobject(eased, _ctx, rawAlpha) {
    const burst = this.burst;
    if (!burst) return;
    if (this.targetOrPoint instanceof Node) {
      const cur = resolveTargetCenter(this.targetOrPoint, 'Flash');
      const local = worldPointToParentLocal(burst.parent, cur.x, cur.y);
      burst.x = local.x;
      burst.y = local.y;
    }
    const raw = typeof rawAlpha === 'number' ? rawAlpha : eased;
    const p = clamp(eased, 0, 1);
    const active = raw > 1e-5 && raw < 1 - 1e-5;
    burst.visible = active;
    burst.opacity = active ? 1 : 0;
    burst.progress = p;
  }
}

export class Broadcast extends Animation {
  constructor(targetOrPoint, opts = {}) {
    const center = resolveTargetCenter(targetOrPoint, 'Broadcast');
    const safeOpts = assertPlainOptions(opts, 'Broadcast');
    super(targetOrPoint instanceof Node ? targetOrPoint : null, {
      runTime: 1.0,
      rateFunc: safeOpts.rateFunc ?? safeOpts.ease ?? 'linear',
      ...safeOpts,
    });
    this.targetOrPoint = targetOrPoint;
    this._center = center;
    this._opts = safeOpts;
    this.ripple = null;
    this._supportsSubmobjectLag = false;
  }

  getAllMobjects() {
    return this.ripple ? [this.ripple] : [];
  }

  begin(ctx = {}) {
    if (!this.ripple) {
      this.ripple = new BroadcastRipple({
        x: this._center.x,
        y: this._center.y,
        numRings: this._opts.numRings ?? 5,
        minRadius: this._opts.minRadius ?? 10,
        maxRadius: this._opts.maxRadius ?? 220,
        color: this._opts.color ?? PALETTE.accentSlate,
        strokeWidth: this._opts.strokeWidth ?? 2,
        opacity: 0,
        visible: false,
        progress: 0,
      });
    }
    super.begin(ctx);
    return this;
  }

  _hideBeforeStart(touched = null) {
    if (this.ripple && (!touched || !touched.has(this.ripple))) {
      this.ripple.visible = false;
      this.ripple.opacity = 0;
      this.ripple.progress = 0;
    }
  }

  _prepareScheduleOnTimeline(timeline, _startTime, ctx) {
    mountOverlayNode(this.ripple, this.targetOrPoint, this._opts, ctx);
    const local = worldPointToParentLocal(this.ripple.parent, this._center.x, this._center.y);
    this.ripple.x = local.x;
    this.ripple.y = local.y;
    timeline.registerTarget(this.ripple);
  }

  interpolateMobject(eased, _ctx, rawAlpha) {
    const ripple = this.ripple;
    if (!ripple) return;
    if (this.targetOrPoint instanceof Node) {
      const cur = resolveTargetCenter(this.targetOrPoint, 'Broadcast');
      const local = worldPointToParentLocal(ripple.parent, cur.x, cur.y);
      ripple.x = local.x;
      ripple.y = local.y;
    }
    const raw = typeof rawAlpha === 'number' ? rawAlpha : eased;
    const p = clamp(eased, 0, 1);
    const active = raw > 1e-5 && raw < 1 - 1e-5;
    ripple.visible = active;
    ripple.opacity = active ? 1 : 0;
    ripple.progress = p;
  }
}

export class ApplyWave extends Animation {
  constructor(mobject, opts = {}) {
    assertNode(mobject, 'ApplyWave');
    const safeOpts = assertPlainOptions(opts, 'ApplyWave');
    const amplitude = assertFiniteNum(safeOpts.amplitude ?? 20, 'ApplyWave', 'amplitude');
    const ripples = assertFiniteNum(safeOpts.ripples ?? 1, 'ApplyWave', 'ripples');
    const dir = parseVector2D(safeOpts.direction ?? { x: 0, y: -1 }, 'ApplyWave', 'direction');
    const mag = Math.hypot(dir.x, dir.y) || 1;
    super(mobject, {
      runTime: 0.9,
      rateFunc: safeOpts.rateFunc ?? safeOpts.ease ?? 'linear',
      ...safeOpts,
    });
    this.amplitude = amplitude;
    this.ripples = ripples;
    this._ux = dir.x / mag;
    this._uy = dir.y / mag;
    this._supportsSubmobjectLag = false;
  }

  interpolateMobject(eased) {
    const u = clamp(eased, 0, 1);
    const env = thereAndBack(u);
    if (env <= 1e-6) return;
    const node = this.mobject;
    if (node instanceof VectorPath) {
      const curSegs = node.segments;
      if (!Array.isArray(curSegs) || curSegs.length === 0) return;
      const lb = node.getLocalBounds();
      const span = Math.max(1, lb.width);
      const minX = lb.x;
      node.segments = curSegs.map((seg) =>
        seg.map((pt) => {
          const relX = (pt.x - minX) / span;
          const phase = (relX - u) * this.ripples * TWO_PI;
          const disp = this.amplitude * env * Math.sin(phase);
          return { x: pt.x + this._ux * disp, y: pt.y + this._uy * disp };
        }),
      );
      if (typeof node.invalidateBounds === 'function') node.invalidateBounds();
      return;
    }
    const disp = this.amplitude * env * Math.sin(u * this.ripples * TWO_PI);
    node.x = normZero(node.x + this._ux * disp);
    node.y = normZero(node.y + this._uy * disp);
  }
}

export class Swap extends Animation {
  constructor(nodeA, nodeB, opts = {}) {
    assertNode(nodeA, 'Swap', 'nodeA');
    assertNode(nodeB, 'Swap', 'nodeB');
    const safeOpts = assertPlainOptions(opts, 'Swap');
    const pathArc = assertFiniteNum(safeOpts.pathArc ?? Math.PI * 0.5, 'Swap', 'pathArc');
    super(nodeA, {
      runTime: 0.75,
      rateFunc: safeOpts.rateFunc ?? safeOpts.ease ?? 'power3.inOut',
      ...safeOpts,
    });
    this.nodeA = nodeA;
    this.nodeB = nodeB;
    this.pathArc = pathArc;
    this._supportsSubmobjectLag = false;
  }

  getAllMobjects() {
    return [this.nodeA, this.nodeB];
  }

  _prepareScheduleOnTimeline(timeline, startTime, ctx) {
    mountNodeIfNeeded(this.nodeA, ctx);
    mountNodeIfNeeded(this.nodeB, ctx, this.nodeA.parent);
  }

  interpolateMobject(eased) {
    const u = clamp(eased, 0, 1);
    const ax = this.nodeA.x;
    const ay = this.nodeA.y;
    const bx = this.nodeB.x;
    const by = this.nodeB.y;
    const pA = evalChordArc(ax, ay, bx, by, u, this.pathArc);
    const pB = evalChordArc(bx, by, ax, ay, u, this.pathArc);
    this.nodeA.x = normZero(pA.x);
    this.nodeA.y = normZero(pA.y);
    this.nodeB.x = normZero(pB.x);
    this.nodeB.y = normZero(pB.y);
  }
}

export class CyclicReplace extends Animation {
  constructor(...args) {
    let nodes;
    let opts = {};
    if (args.length > 0 && Array.isArray(args[0])) {
      nodes = [...args[0]];
      opts = args[1] ?? {};
    } else {
      const last = args[args.length - 1];
      const hasOpts = last && typeof last === 'object' && !(last instanceof Node);
      nodes = hasOpts ? args.slice(0, -1) : [...args];
      if (hasOpts) opts = last;
    }
    if (!Array.isArray(nodes) || nodes.length < 2) {
      throw new RangeError(`CyclicReplace requires at least 2 Nodes, got ${nodes?.length ?? 0}`);
    }
    for (let i = 0; i < nodes.length; i++) {
      assertNode(nodes[i], 'CyclicReplace', `nodes[${i}]`);
    }
    const safeOpts = assertPlainOptions(opts, 'CyclicReplace');
    const pathArc = assertFiniteNum(safeOpts.pathArc ?? Math.PI * 0.35, 'CyclicReplace', 'pathArc');
    super(nodes[0], {
      runTime: 0.8,
      rateFunc: safeOpts.rateFunc ?? safeOpts.ease ?? 'power3.inOut',
      ...safeOpts,
    });
    this.nodes = nodes;
    this.pathArc = pathArc;
    this._supportsSubmobjectLag = false;
  }

  getAllMobjects() {
    return [...this.nodes];
  }

  _prepareScheduleOnTimeline(timeline, startTime, ctx) {
    for (const n of this.nodes) {
      mountNodeIfNeeded(n, ctx);
    }
  }

  interpolateMobject(eased) {
    const u = clamp(eased, 0, 1);
    const n = this.nodes.length;
    const starts = this.nodes.map((node) => ({ x: node.x, y: node.y }));
    for (let i = 0; i < n; i++) {
      const from = starts[i];
      const to = starts[(i + 1) % n];
      const pos = evalChordArc(from.x, from.y, to.x, to.y, u, this.pathArc);
      this.nodes[i].x = normZero(pos.x);
      this.nodes[i].y = normZero(pos.y);
    }
  }
}

export class Restore extends Animation {
  constructor(mobject, opts = {}) {
    assertNode(mobject, 'Restore');
    const saved = typeof mobject.getSavedState === 'function' ? mobject.getSavedState() : mobject._savedState;
    if (!saved) {
      throw new Error(`Restore requires node "${mobject.id}" to have a saved state; call node.saveState() first`);
    }
    const safeOpts = assertPlainOptions(opts, 'Restore');
    super(mobject, {
      runTime: 0.75,
      rateFunc: safeOpts.rateFunc ?? safeOpts.ease ?? 'power3.inOut',
      ...safeOpts,
    });
    this.recursive = safeOpts.recursive !== false;
    this._entries = [];
    this._supportsSubmobjectLag = false;
  }

  getAllMobjects() {
    if (this._entries.length > 0) return this._entries.map((e) => e.node);
    return [this.mobject];
  }

  begin(ctx = {}) {
    super.begin(ctx);
    this._entries = [];
    const collect = (n) => {
      const snap = typeof n.getSavedState === 'function' ? n.getSavedState() : n._savedState;
      if (snap) {
        this._entries.push({ node: n, savedClone: deepClone(snap) });
      }
      if (this.recursive && Array.isArray(n.children)) {
        for (const ch of n.children) {
          if (ch instanceof Node) collect(ch);
        }
      }
    };
    collect(this.mobject);
    return this;
  }

  interpolateMobject(eased) {
    const u = clamp(eased, 0, 1);
    for (const { node, savedClone } of this._entries) {
      if (u >= 1 - 1e-6) {
        node._applyPropSnapshot(savedClone);
        node._syncDynamicDomStyles?.();
        continue;
      }
      for (const [k, targetVal] of Object.entries(savedClone)) {
        const curVal = node[k];
        if (typeof targetVal === 'number' && typeof curVal === 'number') {
          node[k] = normZero(lerp(curVal, targetVal, u));
        } else if (typeof targetVal === 'string' && typeof curVal === 'string') {
          if (parseCssColor(curVal) && parseCssColor(targetVal)) {
            node[k] = blendPaint(curVal, targetVal, u);
          } else if (u >= 0.5) {
            node[k] = targetVal;
          }
        } else if (isGradientDescriptor(targetVal) || isGradientDescriptor(curVal)) {
          node[k] = blendPaint(curVal, targetVal, u);
        } else if (
          k === 'segments'
          && node instanceof VectorPath
          && Array.isArray(curVal)
          && Array.isArray(targetVal)
          && curVal.length > 0
          && targetVal.length > 0
        ) {
          if (curVal.length === targetVal.length) {
            node.segments = curVal.map((segA, idx) => {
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
            const [alignedA, alignedB] = alignPaths(node, savedPath);
            node.segments = alignedA.segments.map((segA, idx) => {
              const segB = alignedB.segments[idx];
              return [
                { x: lerp(segA[0].x, segB[0].x, u), y: lerp(segA[0].y, segB[0].y, u) },
                { x: lerp(segA[1].x, segB[1].x, u), y: lerp(segA[1].y, segB[1].y, u) },
                { x: lerp(segA[2].x, segB[2].x, u), y: lerp(segA[2].y, segB[2].y, u) },
                { x: lerp(segA[3].x, segB[3].x, u), y: lerp(segA[3].y, segB[3].y, u) },
              ];
            });
            node.subpathBreaks = [...(u >= 0.5 ? alignedB.subpathBreaks : alignedA.subpathBreaks)];
            node.closedSubpaths = [...(u >= 0.5 ? alignedB.closedSubpaths : alignedA.closedSubpaths)];
          }
          if (typeof node.invalidateBounds === 'function') node.invalidateBounds();
        } else if (u >= 0.5) {
          node[k] = typeof targetVal === 'object' && targetVal !== null ? deepClone(targetVal) : targetVal;
        }
      }
      node._syncDynamicDomStyles?.();
    }
  }
}

export class Homotopy extends Animation {
  constructor(fnOrPath, pathOrFn, opts = {}) {
    let fn;
    let pathNode;
    if (typeof fnOrPath === 'function') {
      fn = fnOrPath;
      pathNode = pathOrFn;
    } else if (fnOrPath instanceof VectorPath && typeof pathOrFn === 'function') {
      pathNode = fnOrPath;
      fn = pathOrFn;
    } else {
      throw new TypeError('Homotopy requires (fn, VectorPath, opts)');
    }
    if (!(pathNode instanceof VectorPath)) {
      throw new TypeError(`Homotopy requires a VectorPath instance, got ${pathNode?.type ?? typeof pathNode}`);
    }
    const safeOpts = assertPlainOptions(opts, 'Homotopy');
    const subdivideSteps = safeOpts.subdivideSteps ?? 4;
    if (typeof subdivideSteps !== 'number' || !Number.isInteger(subdivideSteps) || subdivideSteps < 1) {
      throw new RangeError(`Homotopy subdivideSteps must be an integer >= 1, got ${subdivideSteps}`);
    }
    super(pathNode, {
      runTime: 1.0,
      rateFunc: safeOpts.rateFunc ?? safeOpts.ease ?? 'linear',
      ...safeOpts,
    });
    this.fn = fn;
    this.subdivideSteps = subdivideSteps;
    this._supportsSubmobjectLag = false;
  }

  interpolateMobject(eased) {
    const u = clamp(eased, 0, 1);
    const mapPt = (pt) => {
      const res = this.fn(pt.x, pt.y, u);
      const mapped = parseVector2D(res, 'Homotopy', 'fn(x, y, t)');
      return { x: mapped.x, y: mapped.y };
    };
    const { segments: baseSegs, subpathBreaks: baseBreaks } = subdivideSegmentsForHomotopy(
      this.mobject.segments,
      this.mobject.subpathBreaks,
      this.subdivideSteps,
    );
    this.mobject.segments = baseSegs.map(([p0, c1, c2, p1]) => [
      mapPt(p0),
      mapPt(c1),
      mapPt(c2),
      mapPt(p1),
    ]);
    this.mobject.subpathBreaks = [...baseBreaks];
    if (typeof this.mobject.invalidateBounds === 'function') this.mobject.invalidateBounds();
  }
}

export class ComplexHomotopy extends Homotopy {
  constructor(fnOrPath, pathOrFn, opts = {}) {
    let fn;
    let pathNode;
    if (typeof fnOrPath === 'function') {
      fn = fnOrPath;
      pathNode = pathOrFn;
    } else if (fnOrPath instanceof VectorPath && typeof pathOrFn === 'function') {
      pathNode = fnOrPath;
      fn = pathOrFn;
    } else {
      throw new TypeError('ComplexHomotopy requires (fn, VectorPath, opts)');
    }
    const safeOpts = assertPlainOptions(opts, 'ComplexHomotopy');
    const unitScale = assertFiniteNum(safeOpts.unitScale ?? 1, 'ComplexHomotopy', 'unitScale');
    if (unitScale <= 0) {
      throw new RangeError(`ComplexHomotopy unitScale must be > 0, got ${unitScale}`);
    }
    const origin = parseVector2D(safeOpts.origin ?? { x: 0, y: 0 }, 'ComplexHomotopy', 'origin');
    const yUp = safeOpts.yUp !== false;

    const realFn = (x, y, t) => {
      const z = {
        re: (x - origin.x) / unitScale,
        im: (yUp ? -(y - origin.y) : (y - origin.y)) / unitScale,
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
        throw new TypeError('ComplexHomotopy fn(z, t) must return { re, im } or [re, im]');
      }
      if (typeof re !== 'number' || !Number.isFinite(re) || typeof im !== 'number' || !Number.isFinite(im)) {
        throw new RangeError(`ComplexHomotopy produced non-finite complex value (${re}, ${im})`);
      }
      return {
        x: origin.x + re * unitScale,
        y: origin.y + (yUp ? -im : im) * unitScale,
      };
    };

    super(realFn, pathNode, safeOpts);
    this.complexFn = fn;
  }
}

export class ShowPassingFlashAnim extends Animation {
  constructor(targetPath, opts = {}) {
    const safeOpts = assertPlainOptions(opts, 'ShowPassingFlashAnim');
    if (!(targetPath instanceof VectorPath) && !(targetPath instanceof ShowPassingFlash)) {
      throw new TypeError(
        `ShowPassingFlashAnim requires a VectorPath or ShowPassingFlash node, got ${targetPath?.type ?? typeof targetPath}`,
      );
    }
    super(targetPath instanceof ShowPassingFlash ? targetPath : null, {
      runTime: 0.65,
      rateFunc: safeOpts.rateFunc ?? safeOpts.ease ?? 'power2.inOut',
      ...safeOpts,
    });
    this.targetPath = targetPath;
    this._opts = safeOpts;
    this.flashNode = targetPath instanceof ShowPassingFlash ? targetPath : null;
    this._supportsSubmobjectLag = false;
  }

  getAllMobjects() {
    return this.flashNode ? [this.flashNode] : [];
  }

  begin(ctx = {}) {
    if (!this.flashNode) {
      this.flashNode = new ShowPassingFlash({
        targetPath: this.targetPath,
        flashWidth: this._opts.flashWidth ?? 0.22,
        color: this._opts.color ?? PALETTE.accentAmber,
        strokeWidth: this._opts.strokeWidth,
        glowBlur: this._opts.glowBlur ?? 12,
        opacity: 0,
        visible: false,
        progress: 0,
      });
    }
    super.begin(ctx);
    return this;
  }

  _hideBeforeStart(touched = null) {
    if (this.flashNode && (!touched || !touched.has(this.flashNode))) {
      this.flashNode.visible = false;
      this.flashNode.opacity = 0;
      this.flashNode.progress = 0;
    }
  }

  _prepareScheduleOnTimeline(timeline, _startTime, ctx) {
    mountOverlayNode(this.flashNode, this.targetPath, this._opts, ctx);
    this.flashNode.progress = 0;
    this.flashNode.visible = false;
    this.flashNode.opacity = 0;
    timeline.registerTarget(this.flashNode);
  }

  interpolateMobject(eased, _ctx, rawAlpha) {
    const node = this.flashNode;
    if (!node) return;
    const p = clamp(eased, 0, 1);
    const active = rawAlpha > 1e-5 && rawAlpha < 1 - 1e-5;
    node.visible = active;
    node.opacity = active ? 1 : 0;
    node.progress = p;
  }

  finish(ctx = this._ctx) {
    if (!this._started) this.begin(ctx);
    if (this.flashNode) {
      this.flashNode.progress = 1;
      this.flashNode.visible = false;
      this.flashNode.opacity = 0;
    }
    return this;
  }
}

// ============================================================================
// `node.animate` Fluent Animation Builder
// ============================================================================

const SYNTHETIC_ANIMATE_METHODS = new Set(['scale', 'rotate']);

function applyRecordedCall(copy, call) {
  const { method, args } = call;
  if (method === 'scale') {
    const factor = args[0];
    const opts = args[1];
    if (opts && typeof opts === 'object' && opts.aboutPoint != null) {
      copy.scaleAboutPoint(factor, opts.aboutPoint);
      return;
    }
    const sf = parseScaleFactor(factor, 'node.animate.scale');
    copy.scaleX = normZero(copy.scaleX * sf.x);
    copy.scaleY = normZero(copy.scaleY * sf.y);
    return;
  }
  if (method === 'rotate') {
    const angle = assertFiniteNum(args[0], 'node.animate.rotate', 'angle');
    const opts = args[1];
    if (opts && typeof opts === 'object' && opts.aboutPoint != null) {
      copy.rotateAboutPoint(angle, opts.aboutPoint);
      return;
    }
    copy.rotation = normZero(copy.rotation + angle);
    return;
  }
  if (typeof copy[method] !== 'function') {
    throw new TypeError(`Node "${copy.id}" (${copy.type}) has no animatable method "${method}"`);
  }
  copy[method](...args);
}

export class AnimateBuilder extends Animation {
  constructor(mobject, opts = {}, initialCalls = []) {
    assertNode(mobject, 'AnimateBuilder');
    const safeOpts = assertPlainOptions(opts, 'AnimateBuilder');
    const pathArc = assertFiniteNum(safeOpts.pathArc ?? 0, 'AnimateBuilder', 'pathArc');
    super(mobject, {
      runTime: 1.0,
      ...safeOpts,
    });
    this._opts = { ...safeOpts };
    this._calls = initialCalls.map((c) => ({ method: c.method, args: [...c.args] }));
    this.pathArc = pathArc;
    this._resolvedOverride = null;
    this._overrideResolved = false;
    this._supportsSubmobjectLag = false;
  }

  get calls() {
    return this._calls.map((c) => ({ method: c.method, args: [...c.args] }));
  }

  _assertNoChainedOverride() {
    if (this._calls.length <= 1) return;
    for (const c of this._calls) {
      if (findAnimationOverride(this.mobject, c.method)) {
        throw new Error(
          `Cannot chain method calls on "${this.mobject.type}.animate" when "${c.method}" has a registered overrideAnimation; compose animations explicitly with Succession() or AnimationGroup()`,
        );
      }
    }
  }

  _recordCall(method, args) {
    if (
      !SYNTHETIC_ANIMATE_METHODS.has(method)
      && typeof this.mobject[method] !== 'function'
      && !findAnimationOverride(this.mobject, method)
    ) {
      throw new TypeError(`Node "${this.mobject.id}" (${this.mobject.type}) has no animatable method "${String(method)}"`);
    }
    this._calls.push({ method, args: [...args] });
    this._resolvedOverride = null;
    this._overrideResolved = false;
    this._assertNoChainedOverride();
    return this;
  }

  _resolveOverrideAnimation(extraOpts = {}) {
    this._assertNoChainedOverride();
    if (this._calls.length !== 1) return null;
    const call = this._calls[0];
    const factory = findAnimationOverride(this.mobject, call.method);
    if (!factory) return null;
    const mergedOpts = { ...this._opts, ...extraOpts };
    const anim = factory(this.mobject, ...call.args, mergedOpts);
    if (!isAnimation(anim)) {
      throw new TypeError(
        `overrideAnimation factory for "${this.mobject.type}.${call.method}" must return an Animation instance`,
      );
    }
    return anim;
  }

  _getOrResolveOverride(extraOpts = null) {
    if (extraOpts && Object.keys(extraOpts).length > 0) {
      return this._resolveOverrideAnimation(extraOpts);
    }
    if (!this._overrideResolved) {
      this._resolvedOverride = this._resolveOverrideAnimation();
      this._overrideResolved = true;
    }
    return this._resolvedOverride;
  }

  build(extraOpts = {}) {
    const safeExtra = assertPlainOptions(extraOpts, 'AnimateBuilder.build');
    const overrideAnim = Object.keys(safeExtra).length > 0
      ? this._resolveOverrideAnimation(safeExtra)
      : this._getOrResolveOverride();
    if (overrideAnim) {
      this._resolvedOverride = overrideAnim;
      this._overrideResolved = true;
      return overrideAnim;
    }
    return new AnimateBuilder(this.mobject, { ...this._opts, ...safeExtra }, this._calls);
  }

  getRunTime() {
    const ov = this._getOrResolveOverride();
    return ov ? ov.getRunTime() : super.getRunTime();
  }

  getAllMobjects() {
    const ov = this._getOrResolveOverride();
    return ov ? ov.getAllMobjects() : super.getAllMobjects();
  }

  begin(ctx = {}) {
    const ov = this._getOrResolveOverride();
    if (ov) {
      this._started = true;
      this._ctx = ctx;
      ov.begin(ctx);
      return this;
    }
    return super.begin(ctx);
  }

  _prepareScheduleOnTimeline(timeline, startTime, ctx) {
    const ov = this._getOrResolveOverride();
    if (ov) {
      ov._prepareScheduleOnTimeline(timeline, startTime, ctx);
      return;
    }
    super._prepareScheduleOnTimeline(timeline, startTime, ctx);
  }

  interpolate(alpha, ctx = this._ctx) {
    if (!this._started) this.begin(ctx);
    if (this._resolvedOverride) {
      this._resolvedOverride.interpolate(alpha, ctx);
      return this;
    }
    return super.interpolate(alpha, ctx);
  }

  interpolateMobject(eased) {
    this._assertNoChainedOverride();
    if (this._calls.length === 0) return;
    const m = this.mobject;
    const liveSnap = m._capturePropSnapshot();
    const childSnaps = m.children.map((ch) => ch._capturePropSnapshot());

    const targetCopy = m.copy();
    const parentRef = m.parent;
    try {
      // Preserve parent coordinate context for layout methods (nextTo/alignTo/toEdge) without attaching to parent.children
      if (parentRef) targetCopy.parent = parentRef;
      for (const call of this._calls) {
        applyRecordedCall(targetCopy, call);
      }
    } finally {
      if (parentRef) targetCopy.parent = null;
    }

    interpolateNodeToTarget(m, liveSnap, targetCopy, eased, {
      pathArc: this.pathArc,
      _childFromSnaps: childSnaps,
    });
  }

  finish(ctx = this._ctx) {
    if (!this._started) this.begin(ctx);
    if (this._resolvedOverride) {
      this._resolvedOverride.finish(ctx);
      return this;
    }
    return super.finish(ctx);
  }

  schedule(timeline, startTime = timeline?.cursor ?? 0, ctx = {}) {
    const ov = this._getOrResolveOverride();
    if (ov) {
      return ov.schedule(timeline, startTime, ctx);
    }
    return super.schedule(timeline, startTime, ctx);
  }
}

const PROXY_SAFE_UNDEFINED_PROPS = new Set(['then', 'toJSON', 'inspect', 'nodeType', '$$typeof', 'asymmetricMatch']);

function createAnimateProxy(node, opts = {}, initialCalls = []) {
  const builder = new AnimateBuilder(node, opts, initialCalls);

  // Callable target so `node.animate({ runTime: 1.5, rateFunc: 'expo.out' }).shift(...)` works
  const callable = function animateConfigurer(callOpts = {}) {
    const safeCallOpts = assertPlainOptions(callOpts, 'node.animate(...)');
    return createAnimateProxy(node, { ...builder._opts, ...safeCallOpts }, builder._calls);
  };

  return new Proxy(callable, {
    getPrototypeOf() {
      return Object.getPrototypeOf(builder);
    },
    has(_target, prop) {
      return (
        prop === ANIMATION_TAG
        || prop in builder
        || SYNTHETIC_ANIMATE_METHODS.has(prop)
        || typeof node[prop] === 'function'
        || Boolean(typeof prop === 'string' && findAnimationOverride(node, prop))
      );
    },
    get(_target, prop, receiver) {
      if (prop === ANIMATION_TAG) return true;
      if (typeof prop === 'symbol') return Reflect.get(builder, prop);
      if (PROXY_SAFE_UNDEFINED_PROPS.has(prop)) return undefined;
      if (prop in builder && !SYNTHETIC_ANIMATE_METHODS.has(prop)) {
        const val = builder[prop];
        return typeof val === 'function' ? val.bind(builder) : val;
      }
      if (
        SYNTHETIC_ANIMATE_METHODS.has(prop)
        || typeof node[prop] === 'function'
        || Boolean(typeof prop === 'string' && findAnimationOverride(node, prop))
      ) {
        return (...args) => {
          builder._recordCall(String(prop), args);
          return receiver;
        };
      }
      return () => {
        throw new TypeError(`Node "${node.id}" (${node.type}) has no animatable method "${String(prop)}"`);
      };
    },
    set(_target, prop, value) {
      builder[prop] = value;
      if (
        prop === 'runTime'
        || prop === 'rateFunc'
        || prop === 'lagRatio'
        || prop === 'remover'
        || prop === 'introducer'
        || prop === 'suspendMobjectUpdating'
        || prop === 'audio'
      ) {
        builder._opts[prop] = value;
        builder._resolvedOverride = null;
        builder._overrideResolved = false;
      }
      return true;
    },
  });
}

// Register `node.animate` factory onto Node without introducing circular core imports
Node._registerAnimateFactory((node) => createAnimateProxy(node));

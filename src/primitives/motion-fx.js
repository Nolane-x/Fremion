/**
 * Alan Becker Kinetic Motion FX Helpers
 * Pure, deterministic, frame-evaluated kinetic helpers:
 * - squashStretch: area/volume-preserving scaling (sx * sy = 1) with zero-scale singularity guard
 * - arcMove: closed-form quadratic Bézier parabolic arc on Timeline
 * - smearTrail: pure velocity-scaled ghost trail metadata & snapshot-safe draw hook
 * - followThrough: pure deterministic lagged driver tracking (timeline-sampled or immediate)
 * - hitStop: deterministic impact freeze window on Timeline (seek-invariant)
 */

import { clamp, lerp } from '../core/easing.js';
import { Node, mulMatrix, transformPoint } from '../core/node.js';
import { PALETTE, LAYOUT } from '../core/palette.js';

const TIME_EPS = 1e-9;
const TWO_PI = Math.PI * 2;
const SMEAR_MODES = new Set(['arc', 'quad', 'limb']);
const SWING_LIMBS = new Set(['handL', 'handR', 'footL', 'footR', 'head']);

function normZero(v) {
  return Math.abs(v) < 1e-12 ? 0 : v;
}

function assertPlainOpts(opts, clsName) {
  if (opts !== undefined && (!opts || typeof opts !== 'object' || Array.isArray(opts))) {
    throw new TypeError(`${clsName} requires an options object`);
  }
}

function assertFiniteNum(val, label) {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new RangeError(`${label} must be a finite number, got ${val}`);
  }
  return normZero(val);
}

function assertNonNegFinite(val, label) {
  assertFiniteNum(val, label);
  if (val < 0) {
    throw new RangeError(`${label} must be >= 0, got ${val}`);
  }
  return normZero(val);
}

function assertPosFinite(val, label) {
  assertFiniteNum(val, label);
  if (val <= 0) {
    throw new RangeError(`${label} must be > 0, got ${val}`);
  }
  return normZero(val);
}

function assertPoint(pt, label) {
  if (!pt || typeof pt !== 'object' || Array.isArray(pt)) {
    throw new TypeError(`${label} must be a { x, y } point object`);
  }
  if (typeof pt.x !== 'number' || !Number.isFinite(pt.x) || typeof pt.y !== 'number' || !Number.isFinite(pt.y)) {
    throw new RangeError(`${label} must have finite numeric { x, y } coordinates`);
  }
  return { x: normZero(pt.x), y: normZero(pt.y) };
}

function parseColorRgba(color, fallback = { r: 255, g: 255, b: 255, a: 1 }) {
  if (typeof color !== 'string') return fallback;
  const s = color.trim();
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
      if ([r, g, b, a].some(Number.isNaN)) return fallback;
      return { r, g, b, a };
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      if ([r, g, b, a].some(Number.isNaN)) return fallback;
      return { r, g, b, a };
    }
    return fallback;
  }
  const m = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
  if (m) {
    const r = clamp(Number(m[1]), 0, 255);
    const g = clamp(Number(m[2]), 0, 255);
    const b = clamp(Number(m[3]), 0, 255);
    const a = m[4] !== undefined ? clamp(Number(m[4]), 0, 1) : 1;
    if ([r, g, b, a].some(Number.isNaN)) return fallback;
    return { r, g, b, a };
  }
  return fallback;
}

function rgbaStr(rgb, alpha) {
  const r = Math.round(clamp(rgb.r, 0, 255));
  const g = Math.round(clamp(rgb.g, 0, 255));
  const b = Math.round(clamp(rgb.b, 0, 255));
  const a = Number(clamp(alpha, 0, 1).toFixed(4));
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

function traceCircleFallback(ctx, cx, cy, r) {
  if (typeof ctx.arc === 'function') {
    ctx.arc(cx, cy, r, 0, TWO_PI);
    return;
  }
  const k = (4 * (Math.SQRT2 - 1)) / 3;
  const kr = k * r;
  ctx.moveTo(cx + r, cy);
  ctx.bezierCurveTo(cx + r, cy + kr, cx + kr, cy + r, cx, cy + r);
  ctx.bezierCurveTo(cx - kr, cy + r, cx - r, cy + kr, cx - r, cy);
  ctx.bezierCurveTo(cx - r, cy - kr, cx - kr, cy - r, cx, cy - r);
  ctx.bezierCurveTo(cx + kr, cy - r, cx + r, cy - kr, cx + r, cy);
}

function angleInSweep(theta, startAngle, endAngle) {
  const sweep = endAngle - startAngle;
  if (Math.abs(sweep) >= TWO_PI - 1e-9) return true;
  if (sweep >= 0) {
    let rel = (theta - startAngle) % TWO_PI;
    if (rel < 0) rel += TWO_PI;
    return rel <= sweep + 1e-9;
  }
  let rel = (startAngle - theta) % TWO_PI;
  if (rel < 0) rel += TWO_PI;
  return rel <= -sweep + 1e-9;
}

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function applySquash(node, s, anchor, axis, minS, maxS) {
  const clamped = clamp(s, minS, maxS);
  const sy = axis === 'y' ? clamped : 1 / clamped;
  const sx = axis === 'y' ? 1 / clamped : clamped;

  const prevSx = Number.isFinite(node.scaleX) ? node.scaleX : 1;
  const prevSy = Number.isFinite(node.scaleY) ? node.scaleY : 1;
  const lb = typeof node.getLocalBounds === 'function'
    ? node.getLocalBounds()
    : { x: 0, y: 0, width: 0, height: 0 };

  const lx = num(lb?.x, 0);
  const ly = num(lb?.y, 0);
  const lw = num(lb?.width, 0);
  const lh = num(lb?.height, 0);

  if (anchor === 'bottom') {
    node.y = num(node.y, 0) + (ly + lh) * (prevSy - sy);
  } else if (anchor === 'top') {
    node.y = num(node.y, 0) + ly * (prevSy - sy);
  } else if (anchor === 'left') {
    node.x = num(node.x, 0) + lx * (prevSx - sx);
  } else if (anchor === 'right') {
    node.x = num(node.x, 0) + (lx + lw) * (prevSx - sx);
  }

  node.scaleX = sx;
  node.scaleY = sy;
}

/**
 * Volume-preserving squash & stretch: sx * sy = 1 with zero-scale singularity clamp.
 * Supports:
 * - immediate: squashStretch(node, stretch, 'bottom'?, opts?)
 * - timeline-scheduled: squashStretch(node, stretch, { timeline, at, duration, anchor, ease, returnToRest })
 */
export function squashStretch(node, stretch = 1, anchorOrOpts = 'center', maybeOpts = {}) {
  if (!node || typeof node !== 'object') {
    throw new TypeError('squashStretch requires a target node');
  }

  let anchor = 'center';
  let opts = {};
  if (typeof anchorOrOpts === 'string') {
    anchor = anchorOrOpts;
    opts = maybeOpts && typeof maybeOpts === 'object' ? maybeOpts : {};
  } else if (anchorOrOpts && typeof anchorOrOpts === 'object') {
    opts = anchorOrOpts;
    anchor = opts.anchor ?? 'center';
  }

  const minS = Math.max(1e-4, num(opts.minScale, 0.05));
  const maxS = Math.max(minS, num(opts.maxScale, 20));
  const raw = Number(stretch);
  const safeStretch = Number.isFinite(raw) ? clamp(raw, minS, maxS) : 1;
  const axis = opts.axis === 'x' ? 'x' : 'y';

  if (opts.timeline && typeof opts.timeline.action === 'function') {
    const tl = opts.timeline;
    tl.registerTarget(node);
    const at = opts.at !== undefined ? opts.at : tl.cursor;
    const duration = Math.max(0.0001, num(opts.duration, 0.3));
    const returnToRest = opts.returnToRest !== false;

    tl.action(
      (p) => {
        const env = returnToRest ? Math.sin(p * Math.PI) : p;
        const curS = 1 + (safeStretch - 1) * env;
        applySquash(node, curS, anchor, axis, minS, maxS);
      },
      {
        target: node,
        at,
        duration,
        ease: opts.ease ?? 'linear',
        persist: opts.persist ?? true,
        advance: opts.advance,
      },
    );
    return node;
  }

  applySquash(node, safeStretch, anchor, axis, minS, maxS);
  return node;
}

/**
 * Deterministic quadratic Bézier parabolic arc motion on a Timeline.
 */
export function arcMove(timeline, node, p0, p1, arcHeight = 80, opts = {}) {
  if (!timeline || typeof timeline.action !== 'function') {
    throw new TypeError('arcMove requires a Timeline instance');
  }
  if (!node || typeof node !== 'object') {
    throw new TypeError('arcMove requires a target node');
  }

  timeline.registerTarget(node);

  const startPt = { x: num(p0?.x, 0), y: num(p0?.y, 0) };
  const endPt = { x: num(p1?.x, 0), y: num(p1?.y, 0) };
  const h = num(arcHeight, 0);
  const start = opts.at !== undefined ? num(opts.at, timeline.cursor) : timeline.cursor;
  const duration = Math.max(0.0001, num(opts.duration, 0.65));

  timeline.action(
    (p) => {
      node.x = lerp(startPt.x, endPt.x, p);
      node.y = lerp(startPt.y, endPt.y, p) - 4 * h * p * (1 - p);
    },
    {
      target: node,
      at: start,
      duration,
      ease: opts.ease ?? 'power3.inOut',
      persist: opts.persist ?? true,
      advance: opts.advance,
      sfx: opts.sfx,
      label: opts.label || 'arcMove',
    },
  );

  // Attach pure motion metadata on the just-pushed action for deterministic followThrough sampling
  const pushed = timeline.actions[timeline.actions.length - 1];
  if (pushed) {
    pushed._motionFx = {
      kind: 'arcMove',
      node,
      p0: startPt,
      p1: endPt,
      arcHeight: h,
    };
  }

  return timeline;
}

/**
 * Velocity-scaled smear/ghost trail. Snapshot-safe across backward seeks.
 * Accepts velocity as `{ vx, vy }` or `{ x, y }`.
 */
export function smearTrail(node, velocity = { vx: 0, vy: 0 }, opts = {}) {
  if (!node || typeof node !== 'object') {
    throw new TypeError('smearTrail requires a target node');
  }

  const vx = num(velocity?.vx ?? velocity?.x, 0);
  const vy = num(velocity?.vy ?? velocity?.y, 0);
  const speed = Math.hypot(vx, vy);
  const copies = Math.max(1, Math.min(12, Math.floor(num(opts.copies, 4))));
  const maxLength = Math.max(0, num(opts.maxLength, 80));
  const factor = num(opts.factor, 0.08);
  const alpha = clamp(num(opts.alpha, 0.45), 0, 1);

  node.smear = {
    vx,
    vy,
    speed,
    copies,
    maxLength,
    factor,
    alpha,
  };

  if (!node._smearHooked) {
    node._smearHooked = true;

    if (typeof node.resetToInitialState === 'function') {
      const origReset = node.resetToInitialState.bind(node);
      node.resetToInitialState = function resetWithSmearCleanup() {
        if (this._initialState) this.smear = null;
        return origReset();
      };
    }

    if (typeof node.draw === 'function') {
      const origDraw = node.draw.bind(node);
      node.draw = function drawWithSmear(ctx, t, stage) {
        const smear = this.smear;
        if (smear && smear.speed > 1e-3 && ctx) {
          const trailLen = Math.min(smear.maxLength, smear.speed * smear.factor);
          if (trailLen > 1e-3) {
            const ux = -smear.vx / smear.speed;
            const uy = -smear.vy / smear.speed;
            const cos = Math.cos(this.rotation || 0);
            const sin = Math.sin(this.rotation || 0);
            const rx = ux * cos + uy * sin;
            const ry = -ux * sin + uy * cos;
            const sx = Math.abs(this.scaleX || 1) > 1e-4 ? this.scaleX : 1;
            const sy = Math.abs(this.scaleY || 1) > 1e-4 ? this.scaleY : 1;
            const lx = rx / sx;
            const ly = ry / sy;

            const baseAlpha = ctx.globalAlpha ?? 1;
            for (let i = smear.copies; i >= 1; i--) {
              const frac = i / smear.copies;
              const step = trailLen * frac;
              ctx.save();
              ctx.globalAlpha = baseAlpha * smear.alpha * (1 - frac * 0.75);
              ctx.translate(lx * step, ly * step);
              origDraw(ctx, t, stage);
              ctx.restore();
            }
          }
        }
        return origDraw(ctx, t, stage);
      };
    }
  }

  return node;
}

function sampleDriverPositionAtTime(timeline, driver, tSample) {
  const plainSnap = timeline._plainSnapshots?.get(driver);
  let x = num(driver._initialState?.x ?? plainSnap?.x ?? driver.x, 0);
  let y = num(driver._initialState?.y ?? plainSnap?.y ?? driver.y, 0);

  const ops = Array.isArray(timeline._ops) && timeline._ops.length > 0
    ? timeline._ops
    : [...(timeline.tweens || []), ...(timeline.actions || [])].sort(
        (a, b) => (a.start - b.start) || (a._order - b._order),
      );

  for (const op of ops) {
    if (tSample + TIME_EPS < op.start) break;

    if (op._kind === 'tween' && op.target === driver) {
      const hasX = Object.hasOwn(op.props, 'x') && typeof op.props.x === 'number';
      const hasY = Object.hasOwn(op.props, 'y') && typeof op.props.y === 'number';
      if (!hasX && !hasY) continue;

      if (op.duration === 0 || tSample >= op.end - TIME_EPS) {
        if (hasX) x = op.props.x;
        if (hasY) y = op.props.y;
      } else {
        const rawP = clamp((tSample - op.start) / op.duration, 0, 1);
        const eased = op.easeFn(rawP);
        if (hasX) {
          const x0 = num(op._resolvedFrom?.x, x);
          x = lerp(x0, op.props.x, eased);
        }
        if (hasY) {
          const y0 = num(op._resolvedFrom?.y, y);
          y = lerp(y0, op.props.y, eased);
        }
      }
    } else if (op._kind === 'action' && op._motionFx?.kind === 'arcMove' && op._motionFx.node === driver) {
      const fx = op._motionFx;
      let p;
      if (tSample >= op.end - TIME_EPS) {
        if (!op.persist && tSample > op.end + TIME_EPS) continue;
        p = op.persist ? 1 : op.easeFn(1);
      } else {
        const rawP = clamp((tSample - op.start) / op.duration, 0, 1);
        p = op.easeFn(rawP);
      }
      x = lerp(fx.p0.x, fx.p1.x, p);
      y = lerp(fx.p0.y, fx.p1.y, p) - 4 * fx.arcHeight * p * (1 - p);
    }
  }

  return { x, y };
}

/**
 * Pure deterministic follow-through tracking a driver node.
 * Supports:
 * - timeline-bound mode ({ timeline, lagFrames, offsetX, offsetY, sway })
 * - immediate/in-action mode ({ offsetX, offsetY, lagFrames, velocity, stiffness })
 */
export function followThrough(target, driver, opts = {}) {
  if (!target || typeof target !== 'object') {
    throw new TypeError('followThrough requires a target object');
  }
  if (!driver || typeof driver !== 'object') {
    throw new TypeError('followThrough requires a driver object');
  }

  const offsetX = num(opts.offsetX, 0);
  const offsetY = num(opts.offsetY, 0);
  const lagFrames = Math.max(0, num(opts.lagFrames, 4));
  const stiffness = clamp(num(opts.stiffness, 0.25), 0, 1);
  const sway = num(opts.sway, 0);

  if (opts.timeline && typeof opts.timeline.action === 'function') {
    const tl = opts.timeline;
    tl.registerTarget(target);
    tl.registerTarget(driver);
    const fps = num(tl.fps, 60) > 0 ? num(tl.fps, 60) : 60;
    const lagSec = lagFrames / fps;
    const start = opts.at !== undefined ? num(opts.at, 0) : 0;
    const duration = opts.duration !== undefined
      ? Math.max(0.0001, num(opts.duration, 1))
      : Math.max(0.0001, tl.getDuration() - start);

    tl.action(
      (_p, t) => {
        const tLag = Math.max(0, t - lagSec);
        const lagged = sampleDriverPositionAtTime(tl, driver, tLag);
        const current = sampleDriverPositionAtTime(tl, driver, t);
        target.x = lagged.x + offsetX;
        target.y = lagged.y + offsetY;
        if (sway !== 0 && 'rotation' in target) {
          target.rotation = clamp((current.x - lagged.x) * sway, -0.6, 0.6);
        }
      },
      {
        target,
        at: start,
        duration,
        ease: 'linear',
        persist: opts.persist ?? true,
        advance: false,
      },
    );
    return target;
  }

  const dx = num(driver.x, 0);
  const dy = num(driver.y, 0);
  const vx = num(opts.velocity?.vx ?? opts.velocity?.x ?? driver.smear?.vx, 0);
  const vy = num(opts.velocity?.vy ?? opts.velocity?.y ?? driver.smear?.vy, 0);
  const fps = num(opts.fps, 60) > 0 ? num(opts.fps, 60) : 60;
  const lagSec = lagFrames / fps;

  target.x = dx + offsetX - vx * lagSec * stiffness;
  target.y = dy + offsetY - vy * lagSec * stiffness;
  if (sway !== 0 && 'rotation' in target) {
    target.rotation = clamp(-vx * lagSec * sway, -0.6, 0.6);
  }
  return target;
}

/**
 * Deterministic impact freeze plateau for `frames` frames at `opts.at ?? timeline.cursor`.
 * `frames <= 0` is a safe no-op.
 */
export function hitStop(timeline, frames = 2, opts = {}) {
  if (!timeline || typeof timeline.evaluateTime !== 'function') {
    throw new TypeError('hitStop requires a Timeline instance');
  }

  const fps = num(timeline.fps, 60) > 0 ? num(timeline.fps, 60) : 60;
  const frameCount = Math.max(0, Math.round(num(frames, 0)));
  if (frameCount <= 0) {
    return timeline;
  }

  const start = Math.max(0, num(opts.at !== undefined ? opts.at : timeline.cursor, 0));
  const duration = frameCount / fps;
  const shift = Boolean(opts.shift ?? false);
  const shiftDuration = shift ? Math.max(0, (frameCount - 1) / fps) : 0;

  if (!Array.isArray(timeline._hitStops)) {
    timeline._hitStops = [];
  }
  timeline._hitStops.push({
    start,
    end: start + duration,
    duration,
    shiftDuration,
    shift,
  });
  timeline._hitStops.sort((a, b) => a.start - b.start);

  if (opts.sfx && typeof timeline.sfx === 'function') {
    timeline.sfx(opts.sfx, start);
  }

  if (!timeline._hitStopWrapped) {
    timeline._hitStopWrapped = true;
    const origEvaluateTime = timeline.evaluateTime.bind(timeline);
    timeline.evaluateTime = function evaluateTimeWithHitStop(t) {
      if (!Number.isFinite(t)) {
        throw new TypeError(`Timeline.evaluateTime expects a finite timestamp, got ${t}`);
      }
      let effectiveT = t;
      const stops = this._hitStops;
      if (Array.isArray(stops) && stops.length > 0) {
        let cumulativeShift = 0;
        for (const hs of stops) {
          const checkT = t - cumulativeShift;
          if (checkT >= hs.start - TIME_EPS && checkT < hs.end - TIME_EPS) {
            effectiveT = hs.start;
            break;
          }
          if (checkT >= hs.end - TIME_EPS && hs.shift) {
            cumulativeShift += hs.shiftDuration;
            effectiveT = t - cumulativeShift;
          }
        }
      }
      return origEvaluateTime(effectiveT);
    };
  }

  return timeline;
}

/**
 * Crisp swept polygonal motion wedge for angular swings or linear limb translations.
 */
export class SmearWedge extends Node {
  constructor(opts = {}) {
    assertPlainOpts(opts, 'SmearWedge');
    const safeOpts = opts ?? {};

    const rawMode = safeOpts.mode ?? 'arc';
    if (typeof rawMode !== 'string') {
      throw new TypeError(`SmearWedge mode must be a string, got ${typeof rawMode}`);
    }
    if (!SMEAR_MODES.has(rawMode)) {
      throw new RangeError(`Unknown SmearWedge mode "${rawMode}"; expected 'arc', 'quad', or 'limb'`);
    }

    const rawOpacity = safeOpts.opacity ?? 0.55;
    assertFiniteNum(rawOpacity, 'SmearWedge opacity');
    if (rawOpacity < 0 || rawOpacity > 1) {
      throw new RangeError(`SmearWedge opacity must be in [0, 1], got ${rawOpacity}`);
    }

    const strokeWidth = assertNonNegFinite(safeOpts.strokeWidth ?? 0, 'SmearWedge strokeWidth');
    const drawProgress = safeOpts.drawProgress !== undefined
      ? clamp(assertFiniteNum(safeOpts.drawProgress, 'SmearWedge drawProgress'), 0, 1)
      : 1;

    const subArcsRaw = safeOpts.subArcs ?? 3;
    if (!Number.isInteger(subArcsRaw) || subArcsRaw < 0 || subArcsRaw > 16) {
      throw new RangeError(`SmearWedge subArcs must be an integer in [0, 16], got ${subArcsRaw}`);
    }

    const center = safeOpts.center !== undefined
      ? assertPoint(safeOpts.center, 'SmearWedge center')
      : { x: 0, y: 0 };

    const radiusInner = assertNonNegFinite(safeOpts.radiusInner ?? 24, 'SmearWedge radiusInner');
    const radiusOuter = assertFiniteNum(safeOpts.radiusOuter ?? 72, 'SmearWedge radiusOuter');
    if (radiusOuter < radiusInner) {
      throw new RangeError(
        `SmearWedge radiusOuter (${radiusOuter}) must be >= radiusInner (${radiusInner})`,
      );
    }

    const startAngle = assertFiniteNum(safeOpts.startAngle ?? 0, 'SmearWedge startAngle');
    const endAngle = assertFiniteNum(safeOpts.endAngle ?? Math.PI * 0.5, 'SmearWedge endAngle');

    const arcSegments = safeOpts.arcSegments ?? 20;
    if (!Number.isInteger(arcSegments) || arcSegments < 4) {
      throw new RangeError(`SmearWedge arcSegments must be an integer >= 4, got ${arcSegments}`);
    }

    const p0Start = safeOpts.p0Start !== undefined ? assertPoint(safeOpts.p0Start, 'SmearWedge p0Start') : { x: 0, y: 0 };
    const p0End = safeOpts.p0End !== undefined ? assertPoint(safeOpts.p0End, 'SmearWedge p0End') : { x: 0, y: 0 };
    const p1Start = safeOpts.p1Start !== undefined ? assertPoint(safeOpts.p1Start, 'SmearWedge p1Start') : { x: 0, y: 0 };
    const p1End = safeOpts.p1End !== undefined ? assertPoint(safeOpts.p1End, 'SmearWedge p1End') : { x: 0, y: 0 };

    super({
      idPrefix: 'smear_wedge',
      ...safeOpts,
      opacity: rawOpacity,
      meta: {
        allowOverlap: true,
        ...(safeOpts.meta || {}),
      },
    });

    this.mode = rawMode;
    this.color = safeOpts.color ?? PALETTE.inkPure;
    this.strokeColor = safeOpts.strokeColor ?? null;
    this.strokeWidth = strokeWidth;
    this.subArcs = subArcsRaw;
    this.taperTail = safeOpts.taperTail !== false;
    this.drawProgress = drawProgress;

    this.center = center;
    this.radiusInner = radiusInner;
    this.radiusOuter = radiusOuter;
    this.startAngle = startAngle;
    this.endAngle = endAngle;
    this.arcSegments = arcSegments;

    this.p0Start = p0Start;
    this.p0End = p0End;
    this.p1Start = p1Start;
    this.p1End = p1End;

    this._inRenderPass = false;
    this._lastEvalT = 0;
  }

  resetToInitialState() {
    super.resetToInitialState();
    this._lastEvalT = 0;
  }

  render(ctx, t, stage) {
    this._inRenderPass = true;
    try {
      super.render(ctx, t, stage);
    } finally {
      this._inRenderPass = false;
    }
  }

  _resolveWedgeGeometry(_t = 0, _stage = null) {
    const prog = clamp(num(this.drawProgress, 1), 0, 1);
    if (this.mode === 'arc') {
      const effEnd = lerp(this.startAngle, this.endAngle, prog);
      return {
        mode: 'arc',
        center: this.center,
        radiusInner: this.radiusInner,
        radiusOuter: this.radiusOuter,
        startAngle: this.startAngle,
        endAngle: effEnd,
        arcSegments: this.arcSegments,
      };
    }
    return {
      mode: this.mode,
      p0Start: this.p0Start,
      p0End: {
        x: lerp(this.p0Start.x, this.p0End.x, prog),
        y: lerp(this.p0Start.y, this.p0End.y, prog),
      },
      p1Start: this.p1Start,
      p1End: {
        x: lerp(this.p1Start.x, this.p1End.x, prog),
        y: lerp(this.p1Start.y, this.p1End.y, prog),
      },
    };
  }

  _boundsForGeom(geom) {
    const pad = Math.max(0, num(this.strokeWidth, 0) * 0.5);
    if (geom.mode === 'arc') {
      const { center, radiusInner, radiusOuter, startAngle, endAngle } = geom;
      if (Math.abs(endAngle - startAngle) < 1e-6 && radiusOuter <= 0) {
        return { x: normZero(center.x), y: normZero(center.y), width: 0, height: 0 };
      }
      const angles = [startAngle, endAngle];
      const cardinals = [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5];
      for (const c of cardinals) {
        if (angleInSweep(c, startAngle, endAngle)) {
          angles.push(c);
        }
      }
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const a of angles) {
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        for (const r of [radiusInner, radiusOuter]) {
          const px = center.x + r * ca;
          const py = center.y + r * sa;
          if (px < minX) minX = px;
          if (py < minY) minY = py;
          if (px > maxX) maxX = px;
          if (py > maxY) maxY = py;
        }
      }
      if (!Number.isFinite(minX)) {
        return { x: 0, y: 0, width: 0, height: 0 };
      }
      return {
        x: normZero(minX - pad),
        y: normZero(minY - pad),
        width: normZero(Math.max(0, maxX - minX) + pad * 2),
        height: normZero(Math.max(0, maxY - minY) + pad * 2),
      };
    }

    const pts = [geom.p0Start, geom.p0End, geom.p1Start, geom.p1End];
    const leadLen = Math.hypot(geom.p1End.x - geom.p1Start.x, geom.p1End.y - geom.p1Start.y)
      + Math.hypot(geom.p0End.x - geom.p0Start.x, geom.p0End.y - geom.p0Start.y);
    if (geom._suppressed || leadLen < 1e-6) {
      return {
        x: normZero(geom.p1End.x),
        y: normZero(geom.p1End.y),
        width: 0,
        height: 0,
      };
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    return {
      x: normZero(minX - pad),
      y: normZero(minY - pad),
      width: normZero(Math.max(0, maxX - minX) + pad * 2),
      height: normZero(Math.max(0, maxY - minY) + pad * 2),
    };
  }

  getLocalBounds(t = null) {
    const evalT = t !== null && t !== undefined && Number.isFinite(t) ? t : (this._lastEvalT ?? 0);
    return this._boundsForGeom(this._resolveWedgeGeometry(evalT, null));
  }

  getScreenBounds(camera, width = LAYOUT.width, height = LAYOUT.height, t = 0) {
    const safeT = Number.isFinite(t) ? t : 0;
    const lb = this.getLocalBounds(safeT);
    const effectiveParallax = this.getEffectiveParallax();
    const camMat = camera
      ? camera.getTransformMatrix(width, height, safeT, effectiveParallax)
      : [1, 0, 0, 1, width * 0.5, height * 0.5];
    const screenMat = mulMatrix(camMat, this.getWorldMatrix());

    const p1 = transformPoint(screenMat, lb.x, lb.y);
    const p2 = transformPoint(screenMat, lb.x + lb.width, lb.y);
    const p3 = transformPoint(screenMat, lb.x + lb.width, lb.y + lb.height);
    const p4 = transformPoint(screenMat, lb.x, lb.y + lb.height);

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

  getAuditSubBounds(frame = 0) {
    if (!this.visible || this.opacity <= 0.001) return [];
    const safeFrame = Number.isFinite(frame) ? frame : 0;
    const effFps = Number.isFinite(this.fps) && this.fps > 0
      ? this.fps
      : (Number.isFinite(this._stage?.fps) && this._stage.fps > 0 ? this._stage.fps : LAYOUT.fps);
    const t = safeFrame / effFps;
    const lb = this.getLocalBounds(t);
    const m = this.getWorldMatrix();
    const p1 = transformPoint(m, lb.x, lb.y);
    const p2 = transformPoint(m, lb.x + lb.width, lb.y);
    const p3 = transformPoint(m, lb.x + lb.width, lb.y + lb.height);
    const p4 = transformPoint(m, lb.x, lb.y + lb.height);
    const minX = Math.min(p1.x, p2.x, p3.x, p4.x);
    const minY = Math.min(p1.y, p2.y, p3.y, p4.y);
    const maxX = Math.max(p1.x, p2.x, p3.x, p4.x);
    const maxY = Math.max(p1.y, p2.y, p3.y, p4.y);
    return [{
      id: `${this.id}_wedge`,
      kind: 'smear-wedge',
      x: normZero(minX),
      y: normZero(minY),
      width: normZero(Math.max(0, maxX - minX)),
      height: normZero(Math.max(0, maxY - minY)),
    }];
  }

  draw(ctx, t = 0, stage = null) {
    if (!ctx) return;
    const safeT = Number.isFinite(t) ? t : 0;
    this._lastEvalT = safeT;

    const geom = this._resolveWedgeGeometry(safeT, stage);
    const localAlpha = this._inRenderPass ? 1 : clamp(num(this.opacity, 0.55), 0, 1);
    if (localAlpha <= 0.001) return;

    const rgb = parseColorRgba(this.color, { r: 255, g: 255, b: 255, a: 1 });
    const baseRgbAlpha = clamp(rgb.a, 0, 1);

    if (geom.mode === 'arc') {
      const { center, radiusInner, radiusOuter, startAngle, endAngle, arcSegments } = geom;
      const sweep = endAngle - startAngle;
      if (Math.abs(sweep) < 1e-6 || radiusOuter <= 1e-6) return;

      const steps = Math.max(4, arcSegments);
      ctx.save();
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const a = lerp(startAngle, endAngle, i / steps);
        const px = center.x + radiusOuter * Math.cos(a);
        const py = center.y + radiusOuter * Math.sin(a);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      for (let i = steps; i >= 0; i--) {
        const a = lerp(startAngle, endAngle, i / steps);
        const px = center.x + radiusInner * Math.cos(a);
        const py = center.y + radiusInner * Math.sin(a);
        ctx.lineTo(px, py);
      }
      if (typeof ctx.closePath === 'function') ctx.closePath();

      const midR = 0.5 * (radiusInner + radiusOuter);
      const sx = center.x + midR * Math.cos(startAngle);
      const sy = center.y + midR * Math.sin(startAngle);
      const ex = center.x + midR * Math.cos(endAngle);
      const ey = center.y + midR * Math.sin(endAngle);

      if (this.taperTail && typeof ctx.createLinearGradient === 'function' && Math.hypot(ex - sx, ey - sy) > 1e-4) {
        const grad = ctx.createLinearGradient(sx, sy, ex, ey);
        grad.addColorStop(0, rgbaStr(rgb, 0));
        grad.addColorStop(0.6, rgbaStr(rgb, 0.55 * baseRgbAlpha * localAlpha));
        grad.addColorStop(1, rgbaStr(rgb, baseRgbAlpha * localAlpha));
        ctx.fillStyle = grad;
        ctx.fill();
      } else {
        const prevA = ctx.globalAlpha ?? 1;
        ctx.globalAlpha = prevA * localAlpha * (this.taperTail ? 0.72 : 1);
        ctx.fillStyle = this.color;
        ctx.fill();
        ctx.globalAlpha = prevA;
      }

      if (this.subArcs > 0 && radiusOuter - radiusInner > 1e-3) {
        for (let k = 1; k <= this.subArcs; k++) {
          const frac = k / (this.subArcs + 1);
          const rk = lerp(radiusInner, radiusOuter, frac);
          const arcStart = lerp(startAngle, endAngle, 0.15 + 0.15 * (1 - frac));
          ctx.save();
          ctx.globalAlpha = (ctx.globalAlpha ?? 1) * localAlpha * (0.45 + 0.35 * frac);
          ctx.strokeStyle = this.color;
          ctx.lineWidth = Math.max(1, (radiusOuter - radiusInner) * 0.045);
          ctx.lineCap = 'round';
          ctx.beginPath();
          for (let s = 0; s <= steps; s++) {
            const a = lerp(arcStart, endAngle, s / steps);
            const px = center.x + rk * Math.cos(a);
            const py = center.y + rk * Math.sin(a);
            if (s === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.stroke();
          ctx.restore();
        }
      }

      if (this.strokeColor && this.strokeWidth > 0) {
        ctx.strokeStyle = this.strokeColor;
        ctx.lineWidth = this.strokeWidth;
        ctx.stroke();
      }
      ctx.restore();
      return;
    }

    // Quad / limb wedge mode
    const { p0Start, p0End, p1Start, p1End } = geom;
    const leadLen = Math.hypot(p1End.x - p1Start.x, p1End.y - p1Start.y)
      + Math.hypot(p0End.x - p0Start.x, p0End.y - p0Start.y);
    if (leadLen < 1e-6) return;

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(p0Start.x, p0Start.y);
    ctx.lineTo(p0End.x, p0End.y);
    ctx.lineTo(p1End.x, p1End.y);
    ctx.lineTo(p1Start.x, p1Start.y);
    if (typeof ctx.closePath === 'function') ctx.closePath();

    const sx = 0.5 * (p0Start.x + p1Start.x);
    const sy = 0.5 * (p0Start.y + p1Start.y);
    const ex = 0.5 * (p0End.x + p1End.x);
    const ey = 0.5 * (p0End.y + p1End.y);

    if (this.taperTail && typeof ctx.createLinearGradient === 'function' && Math.hypot(ex - sx, ey - sy) > 1e-4) {
      const grad = ctx.createLinearGradient(sx, sy, ex, ey);
      grad.addColorStop(0, rgbaStr(rgb, 0));
      grad.addColorStop(0.6, rgbaStr(rgb, 0.55 * baseRgbAlpha * localAlpha));
      grad.addColorStop(1, rgbaStr(rgb, baseRgbAlpha * localAlpha));
      ctx.fillStyle = grad;
      ctx.fill();
    } else {
      const prevA = ctx.globalAlpha ?? 1;
      ctx.globalAlpha = prevA * localAlpha * (this.taperTail ? 0.72 : 1);
      ctx.fillStyle = this.color;
      ctx.fill();
      ctx.globalAlpha = prevA;
    }

    if (this.subArcs > 0) {
      for (let k = 1; k <= this.subArcs; k++) {
        const frac = k / (this.subArcs + 1);
        const aStart = { x: lerp(p0Start.x, p1Start.x, frac), y: lerp(p0Start.y, p1Start.y, frac) };
        const aEnd = { x: lerp(p0End.x, p1End.x, frac), y: lerp(p0End.y, p1End.y, frac) };
        const trimmedStart = { x: lerp(aStart.x, aEnd.x, 0.2), y: lerp(aStart.y, aEnd.y, 0.2) };
        ctx.save();
        ctx.globalAlpha = (ctx.globalAlpha ?? 1) * localAlpha * 0.55;
        ctx.strokeStyle = this.color;
        ctx.lineWidth = 1.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(trimmedStart.x, trimmedStart.y);
        ctx.lineTo(aEnd.x, aEnd.y);
        ctx.stroke();
        ctx.restore();
      }
    }

    if (this.strokeColor && this.strokeWidth > 0) {
      ctx.strokeStyle = this.strokeColor;
      ctx.lineWidth = this.strokeWidth;
      ctx.stroke();
    }
    ctx.restore();
  }
}

/**
 * Deterministic limb/swing smear node optionally bound to a StickCharacterRig,
 * explicit sampleFn(t), or angleFn(t), using zero runtime dt accumulation.
 */
export class SwingSmear extends SmearWedge {
  constructor(opts = {}) {
    assertPlainOpts(opts, 'SwingSmear');
    const safeOpts = opts ?? {};

    const limb = safeOpts.limb ?? 'handR';
    if (typeof limb !== 'string' || !SWING_LIMBS.has(limb)) {
      throw new RangeError(
        `Unknown SwingSmear limb "${limb}"; expected one of: handL, handR, footL, footR, head`,
      );
    }

    const lookbackFrames = safeOpts.lookbackFrames ?? 2;
    assertPosFinite(lookbackFrames, 'SwingSmear lookbackFrames');

    const fps = safeOpts.fps ?? LAYOUT.fps;
    assertPosFinite(fps, 'SwingSmear fps');

    if (safeOpts.angleFn !== undefined && safeOpts.angleFn !== null && typeof safeOpts.angleFn !== 'function') {
      throw new TypeError('SwingSmear angleFn must be a function');
    }
    if (safeOpts.sampleFn !== undefined && safeOpts.sampleFn !== null && typeof safeOpts.sampleFn !== 'function') {
      throw new TypeError('SwingSmear sampleFn must be a function');
    }
    if (safeOpts.rig !== undefined && safeOpts.rig !== null
      && (typeof safeOpts.rig !== 'object' || typeof safeOpts.rig.getLimbArcSample !== 'function')) {
      throw new TypeError('SwingSmear rig must be a StickCharacterRig instance');
    }
    if (safeOpts.timeline !== undefined && safeOpts.timeline !== null
      && (typeof safeOpts.timeline !== 'object' || typeof safeOpts.timeline.evaluateTime !== 'function')) {
      throw new TypeError('SwingSmear timeline must be a Timeline instance');
    }

    const isDriven = Boolean(safeOpts.sampleFn || safeOpts.angleFn || safeOpts.rig);

    super({
      idPrefix: 'swing_smear',
      ...safeOpts,
      isTimeDependent: safeOpts.isTimeDependent ?? isDriven,
    });

    this.limb = limb;
    this.pivotSocket = safeOpts.pivotSocket ?? null;
    this.lookbackFrames = lookbackFrames;
    this.fps = fps;
    this.space = safeOpts.space === 'local' ? 'local' : 'world';
    let autoThresholdRadPerSec = null;
    if (safeOpts.autoThresholdRadPerSec !== undefined && safeOpts.autoThresholdRadPerSec !== null) {
      if (typeof safeOpts.autoThresholdRadPerSec !== 'number' || !Number.isFinite(safeOpts.autoThresholdRadPerSec) || safeOpts.autoThresholdRadPerSec < 0) {
        throw new RangeError(`SwingSmear autoThresholdRadPerSec must be null or finite >= 0, got ${safeOpts.autoThresholdRadPerSec}`);
      }
      autoThresholdRadPerSec = normZero(safeOpts.autoThresholdRadPerSec);
    }
    this.autoThresholdRadPerSec = autoThresholdRadPerSec;

    this._rig = safeOpts.rig ?? null;
    this._timeline = safeOpts.timeline ?? null;
    this._angleFn = safeOpts.angleFn ?? null;
    this._sampleFn = safeOpts.sampleFn ?? null;
  }

  _resolveWedgeGeometry(t = 0, stage = null) {
    const safeT = Number.isFinite(t) ? t : 0;
    const effFps = Number.isFinite(stage?.fps) && stage.fps > 0 ? stage.fps : this.fps;
    const dt = this.lookbackFrames / effFps;
    const prog = clamp(num(this.drawProgress, 1), 0, 1);

    if (this._sampleFn) {
      const sample = this._sampleFn(safeT, dt, stage);
      if (sample && typeof sample === 'object') {
        const effDt = Math.max(1e-9, dt);
        const mode = sample.mode ?? this.mode;
        if (mode === 'quad' || mode === 'limb') {
          const p0s = sample.p0Start ?? this.p0Start;
          const p0e = sample.p0End ?? this.p0End;
          const p1s = sample.p1Start ?? this.p1Start;
          const p1e = sample.p1End ?? this.p1End;
          if (this.autoThresholdRadPerSec != null) {
            const angVel = Number.isFinite(sample.angularVelocity)
              ? Math.abs(sample.angularVelocity)
              : (Number.isFinite(sample.sweep) ? Math.abs(sample.sweep) / effDt : null);
            if (angVel != null && angVel < this.autoThresholdRadPerSec) {
              const collapsed = p1e ?? p1s ?? { x: 0, y: 0 };
              return {
                mode,
                p0Start: collapsed,
                p0End: collapsed,
                p1Start: collapsed,
                p1End: collapsed,
                _suppressed: true,
              };
            }
          }
          return {
            mode,
            p0Start: p0s,
            p0End: { x: lerp(p0s.x, p0e.x, prog), y: lerp(p0s.y, p0e.y, prog) },
            p1Start: p1s,
            p1End: { x: lerp(p1s.x, p1e.x, prog), y: lerp(p1s.y, p1e.y, prog) },
          };
        }
        const sAng = Number.isFinite(sample.startAngle) ? sample.startAngle : this.startAngle;
        const eAng = Number.isFinite(sample.endAngle) ? sample.endAngle : this.endAngle;
        const center = sample.center ?? this.center;
        if (this.autoThresholdRadPerSec != null) {
          const angVel = Number.isFinite(sample.angularVelocity)
            ? Math.abs(sample.angularVelocity)
            : Math.abs(eAng - sAng) / effDt;
          if (angVel < this.autoThresholdRadPerSec) {
            return {
              mode: 'arc',
              center,
              radiusInner: 0,
              radiusOuter: 0,
              startAngle: eAng,
              endAngle: eAng,
              arcSegments: this.arcSegments,
              _suppressed: true,
            };
          }
        }
        return {
          mode: 'arc',
          center,
          radiusInner: Number.isFinite(sample.radiusInner) ? Math.max(0, sample.radiusInner) : this.radiusInner,
          radiusOuter: Number.isFinite(sample.radiusOuter)
            ? Math.max(0, sample.radiusOuter)
            : this.radiusOuter,
          startAngle: sAng,
          endAngle: lerp(sAng, eAng, prog),
          arcSegments: this.arcSegments,
        };
      }
    }

    if (this._angleFn) {
      const cur = this._angleFn(safeT);
      const prev = this._angleFn(safeT - dt);
      const effDt = Math.max(1e-9, dt);
      if (cur && typeof cur === 'object') {
        const sAng = Number.isFinite(cur.startAngle) ? cur.startAngle : this.startAngle;
        const eAng = Number.isFinite(cur.endAngle) ? cur.endAngle : this.endAngle;
        const center = cur.center ?? this.center;
        if (this.autoThresholdRadPerSec != null && Math.abs(eAng - sAng) / effDt < this.autoThresholdRadPerSec) {
          return {
            mode: 'arc',
            center,
            radiusInner: 0,
            radiusOuter: 0,
            startAngle: eAng,
            endAngle: eAng,
            arcSegments: this.arcSegments,
            _suppressed: true,
          };
        }
        return {
          mode: 'arc',
          center,
          radiusInner: Number.isFinite(cur.radiusInner) ? Math.max(0, cur.radiusInner) : this.radiusInner,
          radiusOuter: Number.isFinite(cur.radiusOuter) ? Math.max(0, cur.radiusOuter) : this.radiusOuter,
          startAngle: sAng,
          endAngle: lerp(sAng, eAng, prog),
          arcSegments: this.arcSegments,
        };
      }
      const sAng = Number.isFinite(prev) ? prev : this.startAngle;
      const rawEAng = Number.isFinite(cur) ? cur : this.endAngle;
      const delta = Math.atan2(Math.sin(rawEAng - sAng), Math.cos(rawEAng - sAng));
      const eAng = sAng + delta;
      if (this.autoThresholdRadPerSec != null && Math.abs(delta) / effDt < this.autoThresholdRadPerSec) {
        return {
          mode: 'arc',
          center: this.center,
          radiusInner: 0,
          radiusOuter: 0,
          startAngle: eAng,
          endAngle: eAng,
          arcSegments: this.arcSegments,
          _suppressed: true,
        };
      }
      return {
        mode: 'arc',
        center: this.center,
        radiusInner: this.radiusInner,
        radiusOuter: this.radiusOuter,
        startAngle: sAng,
        endAngle: lerp(sAng, eAng, prog),
        arcSegments: this.arcSegments,
      };
    }

    if (this._rig && typeof this._rig.getLimbArcSample === 'function') {
      const arc = this._rig.getLimbArcSample(this.limb, safeT, effFps, {
        lookbackFrames: this.lookbackFrames,
        pivotSocket: this.pivotSocket,
        timeline: this._timeline,
        space: this.parent === this._rig ? 'local' : this.space,
      });
      if (this.mode === 'quad' || this.mode === 'limb') {
        if (this.autoThresholdRadPerSec != null && Math.abs(arc.sweep) / dt < this.autoThresholdRadPerSec) {
          const collapsed = arc.p1End ?? arc.center ?? { x: 0, y: 0 };
          return {
            mode: this.mode,
            p0Start: collapsed,
            p0End: collapsed,
            p1Start: collapsed,
            p1End: collapsed,
            _suppressed: true,
          };
        }
        return {
          mode: this.mode,
          p0Start: arc.p0Start,
          p0End: { x: lerp(arc.p0Start.x, arc.p0End.x, prog), y: lerp(arc.p0Start.y, arc.p0End.y, prog) },
          p1Start: arc.p1Start,
          p1End: { x: lerp(arc.p1Start.x, arc.p1End.x, prog), y: lerp(arc.p1Start.y, arc.p1End.y, prog) },
        };
      }
      if (this.autoThresholdRadPerSec != null && Math.abs(arc.sweep) / dt < this.autoThresholdRadPerSec) {
        return {
          mode: 'arc',
          center: arc.center,
          radiusInner: 0,
          radiusOuter: 0,
          startAngle: arc.endAngle,
          endAngle: arc.endAngle,
          arcSegments: this.arcSegments,
          _suppressed: true,
        };
      }
      return {
        mode: 'arc',
        center: arc.center,
        radiusInner: arc.radiusInner,
        radiusOuter: arc.radiusOuter,
        startAngle: arc.startAngle,
        endAngle: lerp(arc.startAngle, arc.endAngle, prog),
        arcSegments: this.arcSegments,
      };
    }

    return super._resolveWedgeGeometry(safeT, stage);
  }
}

/**
 * Soft multi-stop radial luminous glow / accent halo adhering to Obsidian editorial restraint.
 */
export class FeatheredHalo extends Node {
  constructor(opts = {}) {
    assertPlainOpts(opts, 'FeatheredHalo');
    const safeOpts = opts ?? {};

    const radius = assertPosFinite(safeOpts.radius ?? 90, 'FeatheredHalo radius');
    const innerRadius = assertNonNegFinite(safeOpts.innerRadius ?? 0, 'FeatheredHalo innerRadius');
    if (innerRadius >= radius) {
      throw new RangeError(
        `FeatheredHalo innerRadius (${innerRadius}) must be < radius (${radius})`,
      );
    }

    const feather = assertFiniteNum(safeOpts.feather ?? 0.75, 'FeatheredHalo feather');
    if (feather < 0 || feather > 1) {
      throw new RangeError(`FeatheredHalo feather must be in [0, 1], got ${feather}`);
    }

    const rawOpacity = safeOpts.opacity ?? 0.32;
    assertFiniteNum(rawOpacity, 'FeatheredHalo opacity');
    if (rawOpacity < 0 || rawOpacity > 1) {
      throw new RangeError(`FeatheredHalo opacity must be in [0, 1], got ${rawOpacity}`);
    }
    const clampedOpacity = clamp(rawOpacity, 0, 0.55);

    const pulseAmp = assertNonNegFinite(safeOpts.pulseAmp ?? 0, 'FeatheredHalo pulseAmp');
    const pulseFreq = assertNonNegFinite(safeOpts.pulseFreq ?? 0, 'FeatheredHalo pulseFreq');

    let stops = null;
    if (safeOpts.stops !== undefined && safeOpts.stops !== null) {
      if (!Array.isArray(safeOpts.stops)) {
        throw new TypeError('FeatheredHalo stops must be an Array of { offset, alpha }');
      }
      stops = safeOpts.stops.map((st, idx) => {
        if (!st || typeof st !== 'object') {
          throw new TypeError(`FeatheredHalo stops[${idx}] must be an object or [offset, alpha]`);
        }
        const offset = Array.isArray(st) ? st[0] : st.offset;
        const alpha = Array.isArray(st) ? st[1] : st.alpha;
        assertFiniteNum(offset, `FeatheredHalo stops[${idx}].offset`);
        assertFiniteNum(alpha, `FeatheredHalo stops[${idx}].alpha`);
        if (offset < 0 || offset > 1 || alpha < 0 || alpha > 1) {
          throw new RangeError(`FeatheredHalo stops[${idx}] offset and alpha must be in [0, 1]`);
        }
        return { offset, alpha };
      });
      stops.sort((a, b) => a.offset - b.offset);
    }

    const isPulsing = pulseAmp > 0 && pulseFreq > 0;
    super({
      idPrefix: 'feathered_halo',
      ...safeOpts,
      opacity: clampedOpacity,
      isTimeDependent: safeOpts.isTimeDependent ?? isPulsing,
      meta: {
        allowOverlap: true,
        ...(safeOpts.meta || {}),
      },
    });

    this.radius = radius;
    this.innerRadius = innerRadius;
    this.feather = feather;
    this.color = safeOpts.color ?? PALETTE.accentAmber;
    this.stops = stops;
    this.pulseAmp = pulseAmp;
    this.pulseFreq = pulseFreq;
    this._inRenderPass = false;
    this._lastEvalT = 0;
  }

  resetToInitialState() {
    super.resetToInitialState();
    this._lastEvalT = 0;
  }

  render(ctx, t, stage) {
    this._inRenderPass = true;
    try {
      super.render(ctx, t, stage);
    } finally {
      this._inRenderPass = false;
    }
  }

  _computeRadiusAtTime(t = null) {
    if (this.pulseAmp > 0 && this.pulseFreq > 0) {
      if (t === null || t === undefined) {
        return this.radius * (1 + this.pulseAmp);
      }
      const safeT = Number.isFinite(t) ? t : 0;
      const pulse = Math.sin(TWO_PI * this.pulseFreq * safeT);
      return Math.max(1e-3, this.radius * (1 + this.pulseAmp * pulse));
    }
    return this.radius;
  }

  getLocalBounds(t = null) {
    const r = this._computeRadiusAtTime(t);
    return {
      x: normZero(-r),
      y: normZero(-r),
      width: normZero(r * 2),
      height: normZero(r * 2),
    };
  }

  getScreenBounds(camera, width = LAYOUT.width, height = LAYOUT.height, t = 0) {
    const safeT = Number.isFinite(t) ? t : 0;
    const lb = this.getLocalBounds(safeT);
    const effectiveParallax = this.getEffectiveParallax();
    const camMat = camera
      ? camera.getTransformMatrix(width, height, safeT, effectiveParallax)
      : [1, 0, 0, 1, width * 0.5, height * 0.5];
    const screenMat = mulMatrix(camMat, this.getWorldMatrix());

    const p1 = transformPoint(screenMat, lb.x, lb.y);
    const p2 = transformPoint(screenMat, lb.x + lb.width, lb.y);
    const p3 = transformPoint(screenMat, lb.x + lb.width, lb.y + lb.height);
    const p4 = transformPoint(screenMat, lb.x, lb.y + lb.height);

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

  getAuditSubBounds(frame = 0) {
    if (!this.visible || this.opacity <= 0.001) return [];
    const safeFrame = Number.isFinite(frame) ? frame : 0;
    const effFps = Number.isFinite(this._stage?.fps) && this._stage.fps > 0 ? this._stage.fps : LAYOUT.fps;
    const t = safeFrame / effFps;
    const lb = this.getLocalBounds(t);
    const m = this.getWorldMatrix();
    const p1 = transformPoint(m, lb.x, lb.y);
    const p2 = transformPoint(m, lb.x + lb.width, lb.y);
    const p3 = transformPoint(m, lb.x + lb.width, lb.y + lb.height);
    const p4 = transformPoint(m, lb.x, lb.y + lb.height);
    const minX = Math.min(p1.x, p2.x, p3.x, p4.x);
    const minY = Math.min(p1.y, p2.y, p3.y, p4.y);
    const maxX = Math.max(p1.x, p2.x, p3.x, p4.x);
    const maxY = Math.max(p1.y, p2.y, p3.y, p4.y);
    return [{
      id: `${this.id}_halo`,
      kind: 'halo',
      x: normZero(minX),
      y: normZero(minY),
      width: normZero(maxX - minX),
      height: normZero(maxY - minY),
    }];
  }

  draw(ctx, t = 0, _stage = null) {
    if (!ctx) return;
    const safeT = Number.isFinite(t) ? t : 0;
    const pulse = (this.pulseAmp > 0 && this.pulseFreq > 0)
      ? Math.sin(TWO_PI * this.pulseFreq * safeT)
      : 0;
    const rOut = Math.max(1e-3, this.radius * (1 + this.pulseAmp * pulse));
    const rIn = clamp(this.innerRadius * (1 + this.pulseAmp * pulse), 0, rOut - 1e-4);

    const baseAlpha = this._inRenderPass ? 1 : clamp(num(this.opacity, 0.32), 0, 0.55);
    const effAlpha = clamp(baseAlpha * (1 + 0.25 * this.pulseAmp * pulse), 0, 1);
    if (effAlpha <= 0.001) return;

    const rgb = parseColorRgba(this.color, { r: 234, g: 179, b: 8, a: 1 });
    const colorAlpha = clamp(rgb.a, 0, 1) * effAlpha;

    ctx.save();
    if (typeof ctx.createRadialGradient === 'function') {
      const grad = ctx.createRadialGradient(0, 0, rIn, 0, 0, rOut);
      if (this.stops && this.stops.length > 0) {
        for (const st of this.stops) {
          grad.addColorStop(st.offset, rgbaStr(rgb, st.alpha * colorAlpha));
        }
        if (this.stops[this.stops.length - 1].offset < 1) {
          grad.addColorStop(1, rgbaStr(rgb, 0));
        }
      } else {
        const coreStop = clamp(1 - this.feather, 0, 0.92);
        grad.addColorStop(0, rgbaStr(rgb, colorAlpha));
        if (coreStop > 0.02) {
          grad.addColorStop(coreStop, rgbaStr(rgb, colorAlpha * 0.85));
        }
        const midStop = lerp(coreStop, 1, 0.45);
        const tailStop = lerp(coreStop, 1, 0.78);
        grad.addColorStop(midStop, rgbaStr(rgb, colorAlpha * 0.36));
        grad.addColorStop(tailStop, rgbaStr(rgb, colorAlpha * 0.08));
        grad.addColorStop(1, rgbaStr(rgb, 0));
      }
      ctx.fillStyle = grad;
      ctx.beginPath();
      traceCircleFallback(ctx, 0, 0, rOut);
      ctx.fill();
    } else {
      const rings = 6;
      for (let i = rings; i >= 1; i--) {
        const u = i / rings;
        const rr = lerp(rIn, rOut, u);
        const falloff = Math.pow(1 - u, 1.5 + this.feather);
        const prevA = ctx.globalAlpha ?? 1;
        ctx.globalAlpha = prevA * colorAlpha * clamp(falloff + 0.08, 0, 1) * (1 / rings) * 2.2;
        ctx.fillStyle = this.color;
        ctx.beginPath();
        traceCircleFallback(ctx, 0, 0, rr);
        ctx.fill();
        ctx.globalAlpha = prevA;
      }
    }
    ctx.restore();
  }
}

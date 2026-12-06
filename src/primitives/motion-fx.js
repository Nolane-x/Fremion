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

const TIME_EPS = 1e-9;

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

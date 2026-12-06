/**
 * Pre-Baked Deterministic Verlet Cloth / Scarf / Cape Primitive (`SpringRibbon`)
 *
 * - Extends `Node` with `isTimeDependent = true`, `this._trace` (`SimTrace`), and non-enumerable `get trace()`.
 * - Pre-bakes sub-stepped Verlet cloth constraints over `[0, durationInFrames - 1]` into `SimTrace`
 *   for O(1) bit-identical random-access seeking (`0 -> 240 -> 45 -> 240`).
 * - Zero runtime `dt` state mutation inside `draw()`.
 * - Attaches cleanly to `StickCharacterRig` sockets/anchors or custom functional trajectories.
 * - 100% browser-safe Pure JS ESM (zero platform builtins, zero unseeded randomness, zero wall-clock timers).
 */

import { Node, mulMatrix, invertMatrix, transformPoint } from '../core/node.js';
import { PALETTE, LAYOUT } from '../core/palette.js';
import { clamp, lerp } from '../core/easing.js';
import { deriveSeed, pseudoNoise } from '../core/prng.js';
import { SimTrace } from '../sim/sim-trace.js';

const RIBBON_CHANNELS = Object.freeze(['x', 'y', 'vx', 'vy']);

function normZero(v) {
  return Math.abs(v) < 1e-12 ? 0 : v;
}

function assertPlainOpts(opts, fnName) {
  if (opts !== undefined && (!opts || typeof opts !== 'object' || Array.isArray(opts))) {
    throw new TypeError(`${fnName} requires an options object`);
  }
}

function assertFiniteNum(val, label) {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new RangeError(`${label} must be a finite number, got ${val}`);
  }
  return normZero(val);
}

function assertPositiveFinite(val, label) {
  assertFiniteNum(val, label);
  if (val <= 0) {
    throw new RangeError(`${label} must be > 0, got ${val}`);
  }
  return normZero(val);
}

function assertNonNegativeFinite(val, label) {
  assertFiniteNum(val, label);
  if (val < 0) {
    throw new RangeError(`${label} must be >= 0, got ${val}`);
  }
  return normZero(val);
}

function assertIntInRange(val, min, max, label) {
  if (typeof val !== 'number' || !Number.isInteger(val) || val < min || val > max) {
    throw new RangeError(`${label} must be an integer in [${min}, ${max}], got ${val}`);
  }
  return val;
}

function parseVec2(raw, defaultVec, label) {
  if (raw === undefined || raw === null) {
    return { x: defaultVec.x, y: defaultVec.y };
  }
  if (typeof raw === 'number') {
    return { x: 0, y: assertFiniteNum(raw, label) };
  }
  if (Array.isArray(raw) && raw.length >= 2) {
    return {
      x: assertFiniteNum(raw[0], `${label}[0]`),
      y: assertFiniteNum(raw[1], `${label}[1]`),
    };
  }
  if (typeof raw === 'object') {
    return {
      x: assertFiniteNum(raw.x ?? 0, `${label}.x`),
      y: assertFiniteNum(raw.y ?? 0, `${label}.y`),
    };
  }
  throw new TypeError(`${label} must be a { x, y } object, [x, y] array, or number`);
}

function parseRestDirection(opts) {
  if (opts.restAngle !== undefined) {
    const a = assertFiniteNum(opts.restAngle, 'SpringRibbon restAngle');
    return { x: Math.cos(a), y: Math.sin(a) };
  }
  if (opts.restDirection !== undefined && opts.restDirection !== null) {
    const v = parseVec2(opts.restDirection, { x: -1, y: 0.35 }, 'SpringRibbon restDirection');
    const len = Math.hypot(v.x, v.y);
    if (len < 1e-9) {
      throw new RangeError('SpringRibbon restDirection must have non-zero length');
    }
    return { x: v.x / len, y: v.y / len };
  }
  const len = Math.hypot(-1, 0.35);
  return { x: -1 / len, y: 0.35 / len };
}

export class SpringRibbon extends Node {
  constructor(opts = {}) {
    assertPlainOpts(opts, 'SpringRibbon');
    const safeOpts = opts ?? {};

    const segments = assertIntInRange(safeOpts.segments ?? 10, 2, 64, 'SpringRibbon segments');
    const segmentLength = assertPositiveFinite(safeOpts.segmentLength ?? 12, 'SpringRibbon segmentLength');
    const durationInFrames = assertIntInRange(
      safeOpts.durationInFrames ?? 180,
      1,
      Number.MAX_SAFE_INTEGER,
      'SpringRibbon durationInFrames',
    );
    const fps = assertPositiveFinite(safeOpts.fps ?? LAYOUT.fps, 'SpringRibbon fps');
    const substeps = assertIntInRange(
      safeOpts.substeps ?? 4,
      1,
      Number.MAX_SAFE_INTEGER,
      'SpringRibbon substeps',
    );
    const constraintIters = assertIntInRange(
      safeOpts.constraintIters ?? 4,
      1,
      32,
      'SpringRibbon constraintIters',
    );

    const stiffness = assertPositiveFinite(safeOpts.stiffness ?? 0.85, 'SpringRibbon stiffness');
    if (stiffness > 1) {
      throw new RangeError(`SpringRibbon stiffness must be in (0, 1], got ${stiffness}`);
    }

    const damping = assertPositiveFinite(safeOpts.damping ?? 0.94, 'SpringRibbon damping');
    if (damping > 1) {
      throw new RangeError(`SpringRibbon damping must be in (0, 1], got ${damping}`);
    }

    const gravity = parseVec2(safeOpts.gravity, { x: 0, y: 420 }, 'SpringRibbon gravity');

    let windFn = null;
    let windVec = { x: 0, y: 0 };
    if (typeof safeOpts.wind === 'function') {
      windFn = safeOpts.wind;
    } else if (safeOpts.wind !== undefined && safeOpts.wind !== null) {
      windVec = parseVec2(safeOpts.wind, { x: 0, y: 0 }, 'SpringRibbon wind');
    }

    const turbulenceAmp = assertNonNegativeFinite(safeOpts.turbulenceAmp ?? 0, 'SpringRibbon turbulenceAmp');
    const turbulenceFreq = assertNonNegativeFinite(safeOpts.turbulenceFreq ?? 2.5, 'SpringRibbon turbulenceFreq');
    const drag = assertNonNegativeFinite(safeOpts.drag ?? 0.08, 'SpringRibbon drag');

    const startWidth = assertNonNegativeFinite(safeOpts.startWidth ?? 10, 'SpringRibbon startWidth');
    const endWidth = assertNonNegativeFinite(
      safeOpts.endWidth ?? safeOpts.taperWidth ?? 2,
      'SpringRibbon endWidth',
    );

    let widthFn = null;
    if (safeOpts.widthFn !== undefined && safeOpts.widthFn !== null) {
      if (typeof safeOpts.widthFn !== 'function') {
        throw new TypeError('SpringRibbon widthFn must be a function');
      }
      widthFn = safeOpts.widthFn;
    }

    const strokeWidth = assertNonNegativeFinite(safeOpts.strokeWidth ?? 0, 'SpringRibbon strokeWidth');

    const rawSeed = safeOpts.seed ?? 1337;
    if (typeof rawSeed !== 'number' || !Number.isFinite(rawSeed)) {
      throw new RangeError(`SpringRibbon seed must be a finite number, got ${rawSeed}`);
    }
    const seed = rawSeed >>> 0;

    const restDirection = parseRestDirection(safeOpts);

    // Parse & validate anchor
    const rawAnchor = safeOpts.anchor ?? { x: 0, y: 0 };
    let anchorRig = null;
    let anchorFn = null;
    let anchorSocket = 'neck';
    let anchorOffset = { x: 0, y: 0 };
    let anchorPoint = { x: 0, y: 0 };
    let anchorSpace = safeOpts.anchorSpace ?? null;

    if (typeof rawAnchor === 'function') {
      anchorFn = rawAnchor;
      anchorSpace = anchorSpace ?? 'local';
    } else if (rawAnchor && typeof rawAnchor === 'object' && !Array.isArray(rawAnchor)) {
      if (rawAnchor.rig !== undefined && rawAnchor.rig !== null) {
        const rig = rawAnchor.rig;
        if (
          typeof rig !== 'object'
          || (typeof rig.getSocketWorldTransform !== 'function' && typeof rig.getWorldPosition !== 'function')
        ) {
          throw new TypeError('SpringRibbon anchor.rig must be a StickCharacterRig or Node');
        }
        anchorRig = rig;
        anchorSocket = rawAnchor.socket ?? 'neck';
        if (typeof anchorSocket !== 'string' || !anchorSocket.trim()) {
          throw new RangeError('SpringRibbon anchor.socket must be a non-empty string');
        }
        anchorOffset = {
          x: assertFiniteNum(rawAnchor.offsetX ?? 0, 'SpringRibbon anchor.offsetX'),
          y: assertFiniteNum(rawAnchor.offsetY ?? 0, 'SpringRibbon anchor.offsetY'),
        };
        if (typeof rig.getSocketWorldTransform === 'function') {
          // Validate socket name eagerly
          rig.getSocketWorldTransform(anchorSocket);
        }
        anchorSpace = anchorSpace ?? 'world';
      } else {
        if (typeof rawAnchor.x !== 'number' || !Number.isFinite(rawAnchor.x)
          || typeof rawAnchor.y !== 'number' || !Number.isFinite(rawAnchor.y)) {
          throw new RangeError('SpringRibbon anchor { x, y } must have finite numeric coordinates');
        }
        anchorPoint = { x: normZero(rawAnchor.x), y: normZero(rawAnchor.y) };
        anchorSpace = anchorSpace ?? 'local';
      }
    } else {
      throw new TypeError(
        'SpringRibbon anchor must be { x, y }, { rig, socket? }, or (frame, t) => { x, y }',
      );
    }

    if (anchorSpace !== 'local' && anchorSpace !== 'world') {
      throw new RangeError(`SpringRibbon anchorSpace must be 'local' or 'world', got "${anchorSpace}"`);
    }

    super({
      idPrefix: 'spring_ribbon',
      ...safeOpts,
      isTimeDependent: true,
      meta: {
        allowOverlap: true,
        ...(safeOpts.meta || {}),
      },
    });

    this.segments = segments;
    this.segmentLength = segmentLength;
    this.durationInFrames = durationInFrames;
    this.fps = fps;
    this.substeps = substeps;
    this.constraintIters = constraintIters;
    this.stiffness = stiffness;
    this.damping = damping;
    this.gravity = gravity;
    this.wind = windVec;
    this.turbulenceAmp = turbulenceAmp;
    this.turbulenceFreq = turbulenceFreq;
    this.drag = drag;
    this.startWidth = startWidth;
    this.endWidth = endWidth;
    this.color = safeOpts.color ?? PALETTE.accentAmber;
    this.strokeColor = safeOpts.strokeColor ?? null;
    this.strokeWidth = strokeWidth;
    this.seed = seed;
    this.autoBake = safeOpts.autoBake !== false;
    this.restDirection = restDirection;
    this.anchorPoint = anchorPoint;
    this.anchorSocket = anchorSocket;
    this.anchorOffset = anchorOffset;
    this.anchorSpace = anchorSpace;

    // Non-snapshot internal references (`_`-prefixed so Node.captureInitialState never clones SimTrace or Rig)
    this._anchorRig = anchorRig;
    this._anchorFn = anchorFn;
    this._windFn = windFn;
    this._widthFn = widthFn;
    this._trace = null;
    this._currentFrame = 0;

    if (safeOpts.timeline !== undefined && safeOpts.timeline !== null) {
      if (this.autoBake) {
        this.bake(this.durationInFrames, { timeline: safeOpts.timeline });
      }
    } else if (this.autoBake && !this._anchorRig) {
      this.bake(this.durationInFrames);
    }
  }

  /**
   * Non-enumerable prototype getter exposing immutable pre-baked SimTrace.
   */
  get trace() {
    return this._trace;
  }

  resetToInitialState() {
    super.resetToInitialState();
    this._currentFrame = 0;
  }

  _widthAtFraction(u) {
    if (this._widthFn) {
      const w = Number(this._widthFn(u));
      if (!Number.isFinite(w) || w < 0) {
        throw new RangeError(`SpringRibbon widthFn(${u}) must return a non-negative finite number, got ${w}`);
      }
      return w;
    }
    return lerp(this.startWidth, this.endWidth, clamp(u, 0, 1));
  }

  _maxWidth() {
    if (!this._widthFn) {
      return Math.max(this.startWidth, this.endWidth);
    }
    let maxW = Math.max(this.startWidth, this.endWidth);
    for (let i = 0; i <= this.segments; i++) {
      const w = this._widthAtFraction(i / this.segments);
      if (w > maxW) maxW = w;
    }
    return maxW;
  }

  _ensureBaked() {
    if (!this._trace) {
      if (this.autoBake === false) {
        throw new Error('SpringRibbon has not been baked yet (call .bake() or enable autoBake)');
      }
      // Lazy autoBake inside draw/readout MUST NEVER evaluate or mutate a timeline!
      this.bake(this.durationInFrames);
    }
    return this._trace;
  }

  _resolveAnchorLocal(frame, t, invWorldMat) {
    let raw;
    if (this._anchorFn) {
      raw = this._anchorFn(frame, t);
      if (!raw || typeof raw !== 'object' || !Number.isFinite(raw.x) || !Number.isFinite(raw.y)) {
        throw new RangeError(`SpringRibbon anchorFn(${frame}) must return finite { x, y }`);
      }
    } else if (this._anchorRig) {
      const rig = this._anchorRig;
      let wx;
      let wy;
      if (typeof rig.getSocketWorldTransform === 'function') {
        const st = rig.getSocketWorldTransform(this.anchorSocket);
        wx = st.x + this.anchorOffset.x;
        wy = st.y + this.anchorOffset.y;
      } else {
        const wp = rig.getWorldPosition();
        wx = wp.x + this.anchorOffset.x;
        wy = wp.y + this.anchorOffset.y;
      }
      raw = { x: wx, y: wy };
    } else {
      raw = this.anchorPoint;
    }

    if (this.anchorSpace === 'world' && invWorldMat) {
      const lp = transformPoint(invWorldMat, raw.x, raw.y);
      return { x: normZero(lp.x), y: normZero(lp.y) };
    }
    return { x: normZero(raw.x), y: normZero(raw.y) };
  }

  /**
   * Deterministically pre-bake Verlet cloth positions & velocities across [0, durationInFrames - 1].
   */
  bake(durationInFrames = this.durationInFrames, opts = {}) {
    assertIntInRange(durationInFrames, 1, Number.MAX_SAFE_INTEGER, 'SpringRibbon.bake durationInFrames');
    assertPlainOpts(opts, 'SpringRibbon.bake');
    const safeOpts = opts ?? {};

    const timeline = safeOpts.timeline ?? null;
    if (timeline !== null && typeof timeline.evaluateTime !== 'function' && typeof timeline.evaluateFrame !== 'function') {
      throw new TypeError('SpringRibbon.bake opts.timeline must be a Timeline instance');
    }

    this.durationInFrames = durationInFrames;
    const F = durationInFrames;
    const N = this.segments + 1;
    const fps = this.fps;
    const substeps = this.substeps;
    const dtFrame = 1 / fps;
    const dtSub = dtFrame / substeps;
    const dampingSub = Math.pow(this.damping, 1 / substeps);
    const invWorldStatic = invertMatrix(this.getWorldMatrix());

    // 1. Sample anchor trajectory at every integer frame [0 .. F-1]
    const anchors = new Array(F);
    if (timeline) {
      const prevTlTime = timeline._lastEvaluatedTime;
      const hadPrevEval = typeof prevTlTime === 'number' && Number.isFinite(prevTlTime);
      try {
        for (let f = 0; f < F; f++) {
          if (typeof timeline.evaluateTime === 'function') {
            timeline.evaluateTime(f / fps);
          } else {
            timeline.evaluateFrame(f);
          }
          const invWorldF = this.anchorSpace === 'world' ? invertMatrix(this.getWorldMatrix()) : null;
          anchors[f] = this._resolveAnchorLocal(f, f / fps, invWorldF);
        }
      } finally {
        if (hadPrevEval) {
          if (typeof timeline.evaluateTime === 'function') {
            timeline.evaluateTime(prevTlTime);
          } else {
            timeline.evaluateFrame(Math.round(prevTlTime * (timeline.fps ?? fps)));
          }
        } else if (typeof timeline.reset === 'function') {
          timeline.reset();
        } else if (typeof timeline.evaluateTime === 'function') {
          timeline.evaluateTime(0);
        } else {
          timeline.evaluateFrame(0);
        }
      }
    } else {
      for (let f = 0; f < F; f++) {
        anchors[f] = this._resolveAnchorLocal(f, f / fps, invWorldStatic);
      }
    }

    // 2. Initialize Verlet particle chain along restDirection
    const px = new Float64Array(N);
    const py = new Float64Array(N);
    const prevX = new Float64Array(N);
    const prevY = new Float64Array(N);

    let initDirX = this.restDirection.x;
    let initDirY = this.restDirection.y;
    if (this._anchorRig && Number.isFinite(this._anchorRig.facing) && opts.useRigFacing !== false) {
      initDirX = -this._anchorRig.facing * Math.abs(initDirX || 0.9);
      const len = Math.hypot(initDirX, initDirY);
      if (len > 1e-9) {
        initDirX /= len;
        initDirY /= len;
      }
    }

    const a0 = anchors[0];
    for (let i = 0; i < N; i++) {
      px[i] = a0.x + initDirX * this.segmentLength * i;
      py[i] = a0.y + initDirY * this.segmentLength * i;
      prevX[i] = px[i];
      prevY[i] = py[i];
    }

    const data = new Float32Array(F * N * 4);
    const writeFrame = (frameIdx) => {
      const base = frameIdx * N * 4;
      for (let i = 0; i < N; i++) {
        const off = base + i * 4;
        data[off] = px[i];
        data[off + 1] = py[i];
        data[off + 2] = (px[i] - prevX[i]) / dtSub;
        data[off + 3] = (py[i] - prevY[i]) / dtSub;
      }
    };

    writeFrame(0);

    const particleSeeds = new Uint32Array(N);
    for (let i = 0; i < N; i++) {
      particleSeeds[i] = deriveSeed(this.seed, `ribbon_p_${i}`);
    }

    const gx = this.gravity.x;
    const gy = this.gravity.y;
    const segLen = this.segmentLength;
    const stiff = this.stiffness;
    const iters = this.constraintIters;
    const dragAlpha = this.drag > 0 ? 1 - Math.exp(-this.drag * dtSub) : 0;

    // 3. Deterministic sub-stepped Verlet integration
    for (let f = 1; f < F; f++) {
      const prevA = anchors[f - 1];
      const currA = anchors[f];
      const avx = (currA.x - prevA.x) * fps;
      const avy = (currA.y - prevA.y) * fps;

      for (let s = 0; s < substeps; s++) {
        const uSub = (s + 1) / substeps;
        const ax = lerp(prevA.x, currA.x, uSub);
        const ay = lerp(prevA.y, currA.y, uSub);
        const tSub = (f - 1 + uSub) / fps;

        px[0] = ax;
        py[0] = ay;
        prevX[0] = ax;
        prevY[0] = ay;

        for (let i = 1; i < N; i++) {
          const vx = (px[i] - prevX[i]) * dampingSub;
          const vy = (py[i] - prevY[i]) * dampingSub;

          let wx = this.wind.x;
          let wy = this.wind.y;
          if (this._windFn) {
            const wOut = this._windFn(f, tSub, i);
            if (!wOut || typeof wOut !== 'object' || !Number.isFinite(wOut.x) || !Number.isFinite(wOut.y)) {
              throw new RangeError(`SpringRibbon wind(${f}, ${tSub}, ${i}) must return finite { x, y }`);
            }
            wx = wOut.x;
            wy = wOut.y;
          }

          let fx = gx + wx;
          let fy = gy + wy;

          if (this.turbulenceAmp > 0) {
            const nx = pseudoNoise(particleSeeds[i], tSub * this.turbulenceFreq + i * 0.37);
            const ny = pseudoNoise(particleSeeds[i] ^ 0x9e3779b1, tSub * this.turbulenceFreq + i * 0.71);
            fx += nx * this.turbulenceAmp;
            fy += ny * this.turbulenceAmp;
          }

          // Air drag opposing relative anchor motion (exponential substep relaxation, zero rebound)
          const dragVx = vx * (1 - dragAlpha) + avx * dtSub * dragAlpha;
          const dragVy = vy * (1 - dragAlpha) + avy * dtSub * dragAlpha;

          const nextX = px[i] + dragVx + fx * dtSub * dtSub;
          const nextY = py[i] + dragVy + fy * dtSub * dtSub;

          prevX[i] = px[i];
          prevY[i] = py[i];
          px[i] = nextX;
          py[i] = nextY;
        }

        // Distance constraint projection
        for (let iter = 0; iter < iters; iter++) {
          px[0] = ax;
          py[0] = ay;
          for (let i = 1; i < N; i++) {
            const dx = px[i] - px[i - 1];
            const dy = py[i] - py[i - 1];
            const dist = Math.hypot(dx, dy);
            if (dist < 1e-9) {
              px[i] = px[i - 1] + initDirX * segLen;
              py[i] = py[i - 1] + initDirY * segLen;
              continue;
            }
            const err = (dist - segLen) / dist;
            if (i === 1) {
              px[i] -= dx * err * stiff;
              py[i] -= dy * err * stiff;
            } else {
              const half = 0.5 * err * stiff;
              px[i - 1] += dx * half;
              py[i - 1] += dy * half;
              px[i] -= dx * half;
              py[i] -= dy * half;
            }
          }
        }
      }

      writeFrame(f);
    }

    this._trace = new SimTrace({
      durationInFrames: F,
      fps,
      entityCount: N,
      channels: [...RIBBON_CHANNELS],
      data,
      seed: this.seed,
    });

    return this._trace;
  }

  getPointAtFrame(frame, particleIndex = 0) {
    assertFiniteNum(frame, 'SpringRibbon.getPointAtFrame frame');
    assertIntInRange(particleIndex, 0, this.segments, 'SpringRibbon.getPointAtFrame particleIndex');
    const trace = this._ensureBaked();
    const f = clamp(Math.round(frame), 0, trace.frameCount - 1);
    const sample = trace.sampleAtFrame(f, { view: true });
    const base = particleIndex * 4;
    return {
      x: normZero(sample.values[base]),
      y: normZero(sample.values[base + 1]),
      vx: normZero(sample.values[base + 2]),
      vy: normZero(sample.values[base + 3]),
    };
  }

  getPointsAtFrame(frame) {
    assertFiniteNum(frame, 'SpringRibbon.getPointsAtFrame frame');
    const trace = this._ensureBaked();
    const f = clamp(Math.round(frame), 0, trace.frameCount - 1);
    const sample = trace.sampleAtFrame(f, { view: true });
    const N = this.segments + 1;
    const out = new Array(N);
    for (let i = 0; i < N; i++) {
      const base = i * 4;
      out[i] = {
        x: normZero(sample.values[base]),
        y: normZero(sample.values[base + 1]),
        vx: normZero(sample.values[base + 2]),
        vy: normZero(sample.values[base + 3]),
      };
    }
    return out;
  }

  getLocalBounds(frame = null) {
    if (frame !== null && frame !== undefined) {
      assertFiniteNum(frame, 'SpringRibbon.getLocalBounds frame');
    }
    const trace = this._ensureBaked();
    const targetFrame = frame !== null && frame !== undefined
      ? clamp(Math.round(frame), 0, trace.frameCount - 1)
      : clamp(Math.round(this._currentFrame ?? 0), 0, trace.frameCount - 1);

    const sample = trace.sampleAtFrame(targetFrame, { view: true });
    const N = this.segments + 1;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (let i = 0; i < N; i++) {
      const x = sample.values[i * 4];
      const y = sample.values[i * 4 + 1];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }

    if (!Number.isFinite(minX)) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }

    const pad = 0.5 * this._maxWidth() + this.strokeWidth * 0.5;
    return {
      x: normZero(minX - pad),
      y: normZero(minY - pad),
      width: normZero(Math.max(0, maxX - minX) + pad * 2),
      height: normZero(Math.max(0, maxY - minY) + pad * 2),
    };
  }

  getScreenBounds(camera, width = LAYOUT.width, height = LAYOUT.height, t = 0) {
    const safeT = Number.isFinite(t) ? t : 0;
    const frame = Math.round(safeT * this.fps);
    const lb = this.getLocalBounds(frame);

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
    assertFiniteNum(frame, 'SpringRibbon.getAuditSubBounds frame');
    const pts = this.getPointsAtFrame(frame);
    const m = this.getWorldMatrix();
    const out = new Array(this.segments);

    for (let i = 0; i < this.segments; i++) {
      const p0 = pts[i];
      const p1 = pts[i + 1];
      const w0 = this._widthAtFraction(i / this.segments);
      const w1 = this._widthAtFraction((i + 1) / this.segments);
      const pad = 0.5 * Math.max(w0, w1) + this.strokeWidth * 0.5;

      const lx0 = Math.min(p0.x, p1.x) - pad;
      const ly0 = Math.min(p0.y, p1.y) - pad;
      const lx1 = Math.max(p0.x, p1.x) + pad;
      const ly1 = Math.max(p0.y, p1.y) + pad;

      const c1 = transformPoint(m, lx0, ly0);
      const c2 = transformPoint(m, lx1, ly0);
      const c3 = transformPoint(m, lx1, ly1);
      const c4 = transformPoint(m, lx0, ly1);

      const minX = Math.min(c1.x, c2.x, c3.x, c4.x);
      const minY = Math.min(c1.y, c2.y, c3.y, c4.y);
      const maxX = Math.max(c1.x, c2.x, c3.x, c4.x);
      const maxY = Math.max(c1.y, c2.y, c3.y, c4.y);

      out[i] = {
        id: `${this.id}_seg_${i}`,
        kind: 'ribbon-segment',
        x: normZero(minX),
        y: normZero(minY),
        width: normZero(Math.max(0, maxX - minX)),
        height: normZero(Math.max(0, maxY - minY)),
      };
    }
    return out;
  }

  draw(ctx, t = 0, _stage = null) {
    if (!ctx) return;
    const trace = this._ensureBaked();
    const evalTime = typeof t === 'number' && Number.isFinite(t) ? Math.max(0, t) : 0;
    const sample = trace.sampleAtTime(evalTime, { view: true });
    this._currentFrame = sample.frame;

    const N = this.segments + 1;
    const vals = sample.values;
    const leftPts = new Array(N);
    const rightPts = new Array(N);

    for (let i = 0; i < N; i++) {
      const cx = vals[i * 4];
      const cy = vals[i * 4 + 1];

      let tx;
      let ty;
      if (i === 0) {
        tx = vals[4] - cx;
        ty = vals[5] - cy;
      } else if (i === N - 1) {
        tx = cx - vals[(i - 1) * 4];
        ty = cy - vals[(i - 1) * 4 + 1];
      } else {
        tx = vals[(i + 1) * 4] - vals[(i - 1) * 4];
        ty = vals[(i + 1) * 4 + 1] - vals[(i - 1) * 4 + 1];
      }

      const len = Math.hypot(tx, ty);
      let nx;
      let ny;
      if (!Number.isFinite(len) || len < 1e-9) {
        nx = -this.restDirection.y;
        ny = this.restDirection.x;
      } else {
        nx = -ty / len;
        ny = tx / len;
      }

      const hw = this._widthAtFraction(i / this.segments) * 0.5;
      leftPts[i] = { x: cx + nx * hw, y: cy + ny * hw };
      rightPts[i] = { x: cx - nx * hw, y: cy - ny * hw };
    }

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(leftPts[0].x, leftPts[0].y);
    for (let i = 1; i < N; i++) {
      ctx.lineTo(leftPts[i].x, leftPts[i].y);
    }
    for (let i = N - 1; i >= 0; i--) {
      ctx.lineTo(rightPts[i].x, rightPts[i].y);
    }
    if (typeof ctx.closePath === 'function') {
      ctx.closePath();
    }

    if (this.color && this.color !== 'none' && this.color !== 'transparent') {
      ctx.fillStyle = this.color;
      ctx.fill();
    }
    if (this.strokeColor && this.strokeWidth > 0) {
      ctx.strokeStyle = this.strokeColor;
      ctx.lineWidth = this.strokeWidth;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke();
    }
    ctx.restore();
  }
}

export function createVerletRibbon(opts = {}) {
  return new SpringRibbon(opts);
}

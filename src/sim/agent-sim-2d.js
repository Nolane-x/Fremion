/**
 * AgentSim2D — Pre-Baked Deterministic Spatial-Hash Agent Simulation Engine
 *
 * Supports N in [1, 500] agents across 4 modes:
 * - 'sir' / 'epidemic': SIR contagion dynamics (Susceptible / Infected / Recovered)
 * - 'brownian': 2D bounded random walk with elastic wall & pairwise collisions + RMS displacement
 * - 'market': Conservative wealth exchange converging toward heavy-tailed distributions
 * - 'evolution': Replicator-dynamics strategy fitness competition & selection
 *
 * Constitutional invariants:
 * - 100% browser-safe Pure JS ESM (zero node:*, render/*, studio/*, Math.random, Date.now).
 * - Deterministic Mulberry32 PRNG + spatial hash grid rebuilt per frame from integer seed.
 * - Pre-baked SimTrace stored on `_trace` with non-enumerable `get trace()` getter,
 *   avoiding deepClone overhead in `Node.captureInitialState()` and `ShutterMotionBlur`.
 * - `this.isTimeDependent = true` so Hyper-Render & VisualAuditor track continuous motion.
 * - Obsidian Editorial palette (#060608 base, monochrome hierarchy, <= 2 chromatic accents).
 * - All labels/strings normalized via `.normalize('NFC')`.
 */

import { Node, transformPoint } from '../core/node.js';
import { PALETTE, TYPOGRAPHY, LAYOUT } from '../core/palette.js';
import { clamp, lerp } from '../core/easing.js';
import { createPrng, deriveSeed } from '../core/prng.js';
import { computeSpatialPan, DEFAULT_MAX_AUTO_PAN } from '../audio/spatial.js';
import { resolveFontFamily } from '../primitives/text-node.js';
import { SimTrace } from './sim-trace.js';

export const AGENT_SIM_MAX_AGENTS = 500;
export const AGENT_SIM_CHANNELS = Object.freeze(['x', 'y', 'vx', 'vy', 'value']);
export const AGENT_SIM_MODES = Object.freeze([
  'sir',
  'epidemic',
  'brownian',
  'market',
  'evolution',
]);

const DEFAULT_STATE_LABELS = Object.freeze({
  sir: Object.freeze(['Susceptible', 'Infected', 'Recovered']),
  epidemic: Object.freeze(['Susceptible', 'Infected', 'Recovered']),
  brownian: Object.freeze(['Core', 'Diffused']),
  market: Object.freeze(['Low', 'Middle', 'High']),
  evolution: Object.freeze(['Cooperate', 'Compete', 'Adaptive']),
});

function normZero(v) {
  return v === 0 ? 0 : v;
}

function normalizeNfc(str) {
  return String(str ?? '').normalize('NFC');
}

function canonicalMode(mode) {
  return mode === 'epidemic' ? 'sir' : mode;
}

/**
 * Deterministic 2D Spatial Hash Grid over [-width/2, width/2] x [-height/2, height/2].
 * Uses integer cell keys and ascending-index insertion so iteration order is bit-identical.
 */
export class SpatialHashGrid2D {
  constructor(width, height, cellSize) {
    if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
      throw new RangeError(`SpatialHashGrid2D requires positive finite dimensions, got ${width}x${height}`);
    }
    if (!Number.isFinite(cellSize) || cellSize <= 0) {
      throw new RangeError(`SpatialHashGrid2D requires positive cellSize, got ${cellSize}`);
    }
    this.width = width;
    this.height = height;
    this.cellSize = cellSize;
    this.cols = Math.max(1, Math.ceil(width / cellSize));
    this.rows = Math.max(1, Math.ceil(height / cellSize));
    this._cells = new Array(this.cols * this.rows);
    for (let i = 0; i < this._cells.length; i++) {
      this._cells[i] = [];
    }
  }

  clear() {
    for (let i = 0; i < this._cells.length; i++) {
      this._cells[i].length = 0;
    }
  }

  _coords(x, y) {
    const cx = clamp(Math.floor((x + this.width * 0.5) / this.cellSize), 0, this.cols - 1);
    const cy = clamp(Math.floor((y + this.height * 0.5) / this.cellSize), 0, this.rows - 1);
    return [cx, cy];
  }

  insert(idx, x, y) {
    const [cx, cy] = this._coords(x, y);
    this._cells[cy * this.cols + cx].push(idx);
  }

  queryNeighbors(x, y, out = []) {
    out.length = 0;
    const [cx, cy] = this._coords(x, y);
    const x0 = Math.max(0, cx - 1);
    const x1 = Math.min(this.cols - 1, cx + 1);
    const y0 = Math.max(0, cy - 1);
    const y1 = Math.min(this.rows - 1, cy + 1);
    for (let gy = y0; gy <= y1; gy++) {
      const rowOffset = gy * this.cols;
      for (let gx = x0; gx <= x1; gx++) {
        const bucket = this._cells[rowOffset + gx];
        for (let k = 0; k < bucket.length; k++) {
          out.push(bucket[k]);
        }
      }
    }
    return out;
  }
}

export class AgentSim2D extends Node {
  constructor(opts = {}) {
    if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('AgentSim2D constructor requires an options object');
    }
    const o = opts ?? {};
    super({ idPrefix: 'agent_sim', isTimeDependent: true, ...o });
    this.isTimeDependent = o.isTimeDependent !== undefined ? Boolean(o.isTimeDependent) : true;

    const rawMode = o.mode ?? 'sir';
    if (typeof rawMode !== 'string') {
      throw new TypeError(`AgentSim2D mode must be a string, got ${typeof rawMode}`);
    }
    const mode = rawMode.normalize('NFC').trim().toLowerCase();
    if (!AGENT_SIM_MODES.includes(mode)) {
      throw new RangeError(
        `AgentSim2D unknown mode "${rawMode}". Expected one of: ${AGENT_SIM_MODES.join(', ')}`,
      );
    }
    this.mode = mode;

    const rawCount = o.agentCount ?? o.count ?? o.n ?? o.N ?? 120;
    if (typeof rawCount !== 'number' || !Number.isInteger(rawCount) || rawCount < 1 || rawCount > AGENT_SIM_MAX_AGENTS) {
      throw new RangeError(
        `AgentSim2D agentCount must be an integer in [1, ${AGENT_SIM_MAX_AGENTS}], got ${rawCount}`,
      );
    }
    this.agentCount = rawCount;

    const width = o.width ?? 840;
    const height = o.height ?? 500;
    if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0) {
      throw new RangeError(`AgentSim2D width must be a finite number > 0, got ${width}`);
    }
    if (typeof height !== 'number' || !Number.isFinite(height) || height <= 0) {
      throw new RangeError(`AgentSim2D height must be a finite number > 0, got ${height}`);
    }
    this.width = width;
    this.height = height;

    const fps = o.fps ?? LAYOUT.fps;
    if (typeof fps !== 'number' || !Number.isFinite(fps) || fps <= 0) {
      throw new RangeError(`AgentSim2D fps must be a finite number > 0, got ${fps}`);
    }
    this.fps = fps;

    const rawDurationFrames = o.durationInFrames ?? (o.duration != null ? Math.round(Number(o.duration) * fps) : 300);
    if (typeof rawDurationFrames !== 'number' || !Number.isInteger(rawDurationFrames) || rawDurationFrames < 1) {
      throw new RangeError(`AgentSim2D durationInFrames must be an integer >= 1, got ${rawDurationFrames}`);
    }
    this.durationInFrames = rawDurationFrames;

    const rawSeed = o.seed ?? 1337;
    if (typeof rawSeed !== 'number' || !Number.isFinite(rawSeed)) {
      throw new TypeError(`AgentSim2D seed must be a finite number, got ${rawSeed}`);
    }
    this.seed = rawSeed >>> 0;

    const agentRadius = o.agentRadius ?? 5.5;
    if (typeof agentRadius !== 'number' || !Number.isFinite(agentRadius) || agentRadius <= 0) {
      throw new RangeError(`AgentSim2D agentRadius must be > 0, got ${agentRadius}`);
    }
    this.agentRadius = agentRadius;

    const interactionRadius = o.interactionRadius ?? 28;
    if (typeof interactionRadius !== 'number' || !Number.isFinite(interactionRadius) || interactionRadius <= 0) {
      throw new RangeError(`AgentSim2D interactionRadius must be > 0, got ${interactionRadius}`);
    }
    this.interactionRadius = interactionRadius;

    const speed = o.speed ?? 120;
    if (typeof speed !== 'number' || !Number.isFinite(speed) || speed < 0) {
      throw new RangeError(`AgentSim2D speed must be >= 0, got ${speed}`);
    }
    this.speed = speed;

    // Mode-specific configuration
    const infectionProb = o.infectionProb ?? 0.35;
    if (typeof infectionProb !== 'number' || !Number.isFinite(infectionProb) || infectionProb < 0 || infectionProb > 1) {
      throw new RangeError(`AgentSim2D infectionProb must be in [0, 1], got ${infectionProb}`);
    }
    this.infectionProb = infectionProb;

    const recoveryFrames = o.recoveryFrames ?? Math.max(1, Math.round(fps * 2.5));
    if (typeof recoveryFrames !== 'number' || !Number.isInteger(recoveryFrames) || recoveryFrames < 1) {
      throw new RangeError(`AgentSim2D recoveryFrames must be an integer >= 1, got ${recoveryFrames}`);
    }
    this.recoveryFrames = recoveryFrames;

    const initialInfected = o.initialInfected ?? Math.max(1, Math.round(this.agentCount * 0.05));
    if (typeof initialInfected !== 'number' || !Number.isInteger(initialInfected) || initialInfected < 0 || initialInfected > this.agentCount) {
      throw new RangeError(`AgentSim2D initialInfected must be in [0, ${this.agentCount}], got ${initialInfected}`);
    }
    this.initialInfected = initialInfected;

    const initialWealth = o.initialWealth ?? 100;
    if (typeof initialWealth !== 'number' || !Number.isFinite(initialWealth) || initialWealth <= 0) {
      throw new RangeError(`AgentSim2D initialWealth must be > 0, got ${initialWealth}`);
    }
    this.initialWealth = initialWealth;

    const tradeFraction = o.tradeFraction ?? 0.25;
    if (typeof tradeFraction !== 'number' || !Number.isFinite(tradeFraction) || tradeFraction <= 0 || tradeFraction > 1) {
      throw new RangeError(`AgentSim2D tradeFraction must be in (0, 1], got ${tradeFraction}`);
    }
    this.tradeFraction = tradeFraction;

    const mutationRate = o.mutationRate ?? 0.03;
    if (typeof mutationRate !== 'number' || !Number.isFinite(mutationRate) || mutationRate < 0 || mutationRate > 1) {
      throw new RangeError(`AgentSim2D mutationRate must be in [0, 1], got ${mutationRate}`);
    }
    this.mutationRate = mutationRate;

    const brownianSigma = o.brownianSigma ?? 420;
    if (typeof brownianSigma !== 'number' || !Number.isFinite(brownianSigma) || brownianSigma < 0) {
      throw new RangeError(`AgentSim2D brownianSigma must be >= 0, got ${brownianSigma}`);
    }
    this.brownianSigma = brownianSigma;

    const defaultLabels = DEFAULT_STATE_LABELS[this.mode];
    const minStates = canonicalMode(this.mode) === 'brownian' || canonicalMode(this.mode) === 'evolution'
      ? 2
      : defaultLabels.length;
    const normalizeStateLabels = (raw) => {
      if (!Array.isArray(raw)) {
        throw new TypeError('AgentSim2D stateLabels must be an array of strings');
      }
      if (raw.length < minStates) {
        throw new RangeError(
          `AgentSim2D mode "${this.mode}" requires at least ${minStates} stateLabels, got ${raw.length}`,
        );
      }
      return Object.freeze(raw.map((lbl) => normalizeNfc(lbl)));
    };
    const initialLabels = (o.stateLabels !== undefined && o.stateLabels !== null)
      ? normalizeStateLabels(o.stateLabels)
      : normalizeStateLabels(defaultLabels);
    this._stateLabels = initialLabels;
    Object.defineProperty(this, 'stateLabels', {
      enumerable: true,
      configurable: true,
      get() {
        return this._stateLabels;
      },
      set(val) {
        if (val === undefined || val === null) {
          this._stateLabels = normalizeStateLabels(defaultLabels);
          return;
        }
        this._stateLabels = normalizeStateLabels(val);
      },
    });

    // Obsidian Editorial visual styling (monochrome base + <= 2 chromatic accents)
    this.bgColor = o.bgColor ?? PALETTE.bgElevated;
    this.borderColor = o.borderColor ?? PALETTE.inkFaint;
    this.gridColor = o.gridColor ?? 'rgba(39, 39, 42, 0.45)';
    this.primaryColor = o.primaryColor ?? PALETTE.ink;
    this.accentColor = o.accentColor ?? PALETTE.accentAmber;
    this.secondaryAccentColor = o.secondaryAccentColor ?? PALETTE.accentSlate;
    this.mutedColor = o.mutedColor ?? PALETTE.inkDim;
    this.labelColor = o.labelColor ?? PALETTE.inkMuted;

    const normalizeStateColors = (raw) => {
      if (!Array.isArray(raw)) {
        throw new TypeError('AgentSim2D stateColors must be an array of colors');
      }
      const list = raw.length > 0
        ? raw.map((c) => (typeof c === 'string' ? normalizeNfc(c) : c))
        : [this.primaryColor, this.accentColor, this.secondaryAccentColor, this.mutedColor];
      return Object.freeze(list);
    };
    const initialColors = (o.stateColors !== undefined && o.stateColors !== null)
      ? normalizeStateColors(o.stateColors)
      : normalizeStateColors([]);
    this._stateColors = initialColors;
    Object.defineProperty(this, 'stateColors', {
      enumerable: true,
      configurable: true,
      get() {
        return this._stateColors;
      },
      set(val) {
        if (val === undefined || val === null) {
          this._stateColors = normalizeStateColors([]);
          return;
        }
        this._stateColors = normalizeStateColors(val);
      },
    });

    this.showBorder = Boolean(o.showBorder ?? true);
    this.showGrid = Boolean(o.showGrid ?? false);
    this.showTrails = Boolean(o.showTrails ?? false);
    const rawTrailFrames = o.trailFrames ?? 6;
    if (typeof rawTrailFrames !== 'number' || !Number.isFinite(rawTrailFrames) || rawTrailFrames < 1) {
      throw new RangeError(`AgentSim2D trailFrames must be a finite number >= 1, got ${rawTrailFrames}`);
    }
    this.trailFrames = Math.min(20, Math.floor(rawTrailFrames));
    this.showVelocityCues = Boolean(o.showVelocityCues ?? false);
    this.showInteractions = Boolean(o.showInteractions ?? false);
    this._title = o.title != null ? normalizeNfc(o.title) : '';
    Object.defineProperty(this, 'title', {
      enumerable: true,
      configurable: true,
      get() {
        return this._title;
      },
      set(val) {
        this._title = val != null ? normalizeNfc(val) : '';
      },
    });
    this.fontFamily = resolveFontFamily(o.fontFamily ?? 'mono', TYPOGRAPHY.mono);
    this.labelFontFamily = resolveFontFamily(o.labelFontFamily ?? 'sans', TYPOGRAPHY.sans);
    const fontSize = o.fontSize ?? 14;
    if (typeof fontSize !== 'number' || !Number.isFinite(fontSize) || fontSize <= 0) {
      throw new RangeError(`AgentSim2D fontSize must be a finite number > 0, got ${fontSize}`);
    }
    this.fontSize = fontSize;

    this._trace = null;
    this._series = [];

    if (o.autoBake !== false) {
      this.bake(this.durationInFrames);
    }
  }

  /**
   * Non-enumerable prototype getter so `Node.captureInitialState()` and `ShutterMotionBlur`
   * never deep-clone the multi-frame Float32Array trace buffer.
   */
  get trace() {
    return this._trace;
  }

  bake(durationInFrames = this.durationInFrames) {
    if (typeof durationInFrames !== 'number' || !Number.isInteger(durationInFrames) || durationInFrames < 1) {
      throw new RangeError(`AgentSim2D.bake durationInFrames must be an integer >= 1, got ${durationInFrames}`);
    }
    this.durationInFrames = durationInFrames;

    const N = this.agentCount;
    const F = durationInFrames;
    const fps = this.fps;
    const dt = 1 / fps;
    const stride = AGENT_SIM_CHANNELS.length; // 5: x, y, vx, vy, value
    const data = new Float32Array(F * N * stride);
    const metaData = new Int32Array(F * N);
    const events = [];
    const series = new Array(F);

    const canon = canonicalMode(this.mode);
    const stateCount = this.stateLabels.length;
    const prng = createPrng(deriveSeed(this.seed, `agent_sim_${canon}_${N}_${fps}`));

    const margin = Math.max(this.agentRadius + 4, 8);
    const halfW = Math.max(1, this.width * 0.5 - margin);
    const halfH = Math.max(1, this.height * 0.5 - margin);

    const x = new Float64Array(N);
    const y = new Float64Array(N);
    const vx = new Float64Array(N);
    const vy = new Float64Array(N);
    const val = new Float64Array(N);
    const state = new Int32Array(N);
    const x0 = new Float64Array(N);
    const y0 = new Float64Array(N);
    const infectedAge = new Int32Array(N);

    // Initialize agents deterministically
    for (let i = 0; i < N; i++) {
      if (canon === 'brownian') {
        const spawnR = Math.min(halfW, halfH) * 0.22;
        const angle0 = prng.float(0, Math.PI * 2);
        const rad0 = Math.sqrt(prng.next()) * spawnR;
        x[i] = Math.cos(angle0) * rad0;
        y[i] = Math.sin(angle0) * rad0;
        x0[i] = x[i];
        y0[i] = y[i];
        const heading = prng.float(0, Math.PI * 2);
        const spd = this.speed * prng.float(0.4, 1.1);
        vx[i] = Math.cos(heading) * spd;
        vy[i] = Math.sin(heading) * spd;
        val[i] = 0;
        state[i] = 0;
      } else {
        x[i] = prng.float(-halfW, halfW);
        y[i] = prng.float(-halfH, halfH);
        const heading = prng.float(0, Math.PI * 2);
        const spd = this.speed * prng.float(0.65, 1.25);
        vx[i] = Math.cos(heading) * spd;
        vy[i] = Math.sin(heading) * spd;

        if (canon === 'sir') {
          state[i] = i < this.initialInfected ? 1 : 0;
          infectedAge[i] = 0;
          val[i] = state[i] === 1 ? 1.0 : 0.2;
        } else if (canon === 'market') {
          val[i] = this.initialWealth;
          state[i] = 1; // Middle tier initially
        } else {
          // 'evolution'
          state[i] = i % stateCount;
          val[i] = 1.0;
        }
      }
    }

    const cellSize = Math.max(8, this.interactionRadius);
    const grid = new SpatialHashGrid2D(this.width, this.height, cellSize);
    const neighborScratch = [];
    const rInteractSq = this.interactionRadius * this.interactionRadius;
    const brownianThreshold = Math.min(halfW, halfH) * 0.45;
    const epochStep = Math.max(15, Math.round(fps));

    let sirConvergedEmitted = false;
    let marketConvergedEmitted = false;
    let evoConvergedEmitted = false;
    let brownianMilestoneEmitted = false;
    let hadInfected = this.initialInfected > 0;

    const recordFrame = (f) => {
      const fBase = f * N * stride;
      const mBase = f * N;
      const counts = new Array(stateCount).fill(0);
      let sumVal = 0;
      let sumSqVal = 0;
      let minVal = Infinity;
      let maxVal = -Infinity;

      for (let i = 0; i < N; i++) {
        const off = fBase + i * stride;
        const xi = normZero(x[i]);
        const yi = normZero(y[i]);
        const vxi = normZero(vx[i]);
        const vyi = normZero(vy[i]);
        const vi = normZero(val[i]);

        data[off + 0] = xi;
        data[off + 1] = yi;
        data[off + 2] = vxi;
        data[off + 3] = vyi;
        data[off + 4] = vi;

        const st = clamp(state[i], 0, stateCount - 1);
        metaData[mBase + i] = st;
        counts[st]++;

        sumVal += vi;
        sumSqVal += vi * vi;
        if (vi < minVal) minVal = vi;
        if (vi > maxVal) maxVal = vi;
      }

      const meanValue = sumVal / N;
      const variance = Math.max(0, sumSqVal / N - meanValue * meanValue);
      const stdValue = Math.sqrt(variance);
      const ratios = counts.map((c) => c / N);
      const byLabel = {};
      for (let s = 0; s < stateCount; s++) {
        byLabel[this.stateLabels[s]] = counts[s];
      }

      series[f] = Object.freeze({
        frame: f,
        time: f / fps,
        total: N,
        counts: Object.freeze(counts),
        ratios: Object.freeze(ratios),
        byLabel: Object.freeze(byLabel),
        meanValue,
        stdValue,
        rmsValue: Math.sqrt(sumSqVal / N),
        minValue: Number.isFinite(minVal) ? minVal : 0,
        maxValue: Number.isFinite(maxVal) ? maxVal : 0,
      });
    };

    // Frame 0 initial snapshot
    recordFrame(0);

    for (let f = 1; f < F; f++) {
      // 1. Integrate positions & bounce off arena boundaries
      for (let i = 0; i < N; i++) {
        if (canon === 'brownian') {
          const kickScale = this.brownianSigma * Math.sqrt(dt);
          vx[i] = vx[i] * 0.92 + prng.gaussian(0, kickScale);
          vy[i] = vy[i] * 0.92 + prng.gaussian(0, kickScale);
          const maxSpd = Math.max(40, this.speed * 3);
          const spd = Math.hypot(vx[i], vy[i]);
          if (spd > maxSpd) {
            const s = maxSpd / spd;
            vx[i] *= s;
            vy[i] *= s;
          }
        } else if (this.speed > 0) {
          // Mild deterministic heading wander so trajectories remain organic
          const turn = prng.gaussian(0, 0.08);
          const c = Math.cos(turn);
          const s = Math.sin(turn);
          const nvx = vx[i] * c - vy[i] * s;
          const nvy = vx[i] * s + vy[i] * c;
          vx[i] = nvx;
          vy[i] = nvy;
        }

        x[i] += vx[i] * dt;
        y[i] += vy[i] * dt;

        let wallHit = false;
        if (x[i] < -halfW) {
          x[i] = -halfW + (-halfW - x[i]);
          x[i] = clamp(x[i], -halfW, halfW);
          vx[i] = Math.abs(vx[i]);
          wallHit = true;
        } else if (x[i] > halfW) {
          x[i] = halfW - (x[i] - halfW);
          x[i] = clamp(x[i], -halfW, halfW);
          vx[i] = -Math.abs(vx[i]);
          wallHit = true;
        }
        if (y[i] < -halfH) {
          y[i] = -halfH + (-halfH - y[i]);
          y[i] = clamp(y[i], -halfH, halfH);
          vy[i] = Math.abs(vy[i]);
          wallHit = true;
        } else if (y[i] > halfH) {
          y[i] = halfH - (y[i] - halfH);
          y[i] = clamp(y[i], -halfH, halfH);
          vy[i] = -Math.abs(vy[i]);
          wallHit = true;
        }

        if (wallHit && canon === 'brownian' && (f % 10 === 0 || i < 4)) {
          events.push({
            type: 'bounce',
            frame: f,
            x: x[i],
            y: y[i],
            entityId: i,
            magnitude: clamp(Math.hypot(vx[i], vy[i]) / Math.max(1, this.speed * 2), 0.15, 0.85),
            label: 'wall_bounce',
          });
        }
      }

      // 2. Rebuild deterministic spatial hash grid
      grid.clear();
      for (let i = 0; i < N; i++) {
        grid.insert(i, x[i], y[i]);
      }

      // 3. Mode-specific spatial interactions
      if (canon === 'sir') {
        const newlyInfected = new Set();
        const infectors = new Map();

        for (let i = 0; i < N; i++) {
          if (state[i] !== 1) continue;
          grid.queryNeighbors(x[i], y[i], neighborScratch);
          for (let k = 0; k < neighborScratch.length; k++) {
            const j = neighborScratch[k];
            if (j === i || state[j] !== 0 || newlyInfected.has(j)) continue;
            const dx = x[j] - x[i];
            const dy = y[j] - y[i];
            if (dx * dx + dy * dy <= rInteractSq) {
              if (prng.bool(this.infectionProb)) {
                newlyInfected.add(j);
                infectors.set(j, i);
              }
            }
          }
        }

        for (const j of newlyInfected) {
          state[j] = 1;
          infectedAge[j] = 0;
          val[j] = 1.0;
          hadInfected = true;
          events.push({
            type: 'merge',
            frame: f,
            x: x[j],
            y: y[j],
            entityA: infectors.get(j),
            entityB: j,
            magnitude: 0.7,
            pitchValue: clamp((x[j] + halfW) / Math.max(1, halfW * 2), 0, 1),
            label: 'infection',
          });
        }

        let activeInfected = 0;
        for (let i = 0; i < N; i++) {
          if (state[i] === 1) {
            infectedAge[i]++;
            if (infectedAge[i] >= this.recoveryFrames) {
              state[i] = 2;
              val[i] = 0.05;
              events.push({
                type: 'epoch',
                frame: f,
                x: x[i],
                y: y[i],
                entityId: i,
                magnitude: 0.45,
                label: 'recovery',
              });
            } else {
              activeInfected++;
              val[i] = Math.max(0.1, 1 - infectedAge[i] / this.recoveryFrames);
            }
          } else if (state[i] === 0) {
            val[i] = 0.2;
          } else {
            val[i] = 0.05;
          }
        }

        if (hadInfected && activeInfected === 0 && !sirConvergedEmitted) {
          sirConvergedEmitted = true;
          events.push({
            type: 'converge',
            frame: f,
            x: 0,
            y: 0,
            magnitude: 0.9,
            label: 'sir_converged',
          });
        }
      } else if (canon === 'brownian') {
        const minDist = Math.max(this.agentRadius * 2, 4);
        const minDistSq = minDist * minDist;

        for (let i = 0; i < N; i++) {
          grid.queryNeighbors(x[i], y[i], neighborScratch);
          for (let k = 0; k < neighborScratch.length; k++) {
            const j = neighborScratch[k];
            if (j <= i) continue;
            const dx = x[j] - x[i];
            const dy = y[j] - y[i];
            const dSq = dx * dx + dy * dy;
            if (dSq > 1e-8 && dSq < minDistSq) {
              const d = Math.sqrt(dSq);
              const nx = dx / d;
              const ny = dy / d;
              const overlap = (minDist - d) * 0.5;
              x[i] = clamp(x[i] - nx * overlap, -halfW, halfW);
              y[i] = clamp(y[i] - ny * overlap, -halfH, halfH);
              x[j] = clamp(x[j] + nx * overlap, -halfW, halfW);
              y[j] = clamp(y[j] + ny * overlap, -halfH, halfH);

              const rvx = vx[j] - vx[i];
              const rvy = vy[j] - vy[i];
              const vn = rvx * nx + rvy * ny;
              if (vn < 0) {
                vx[i] += vn * nx;
                vy[i] += vn * ny;
                vx[j] -= vn * nx;
                vy[j] -= vn * ny;
              }
            }
          }
        }

        let sumSqDisp = 0;
        for (let i = 0; i < N; i++) {
          const disp = Math.hypot(x[i] - x0[i], y[i] - y0[i]);
          val[i] = disp;
          state[i] = disp <= brownianThreshold ? 0 : 1;
          sumSqDisp += disp * disp;
        }
        const rms = Math.sqrt(sumSqDisp / N);
        if (!brownianMilestoneEmitted && rms >= brownianThreshold) {
          brownianMilestoneEmitted = true;
          events.push({
            type: 'converge',
            frame: f,
            x: 0,
            y: 0,
            magnitude: 0.75,
            value: rms,
            label: 'diffusion_threshold',
          });
        }
        if (f % epochStep === 0) {
          events.push({
            type: 'epoch',
            frame: f,
            x: 0,
            y: 0,
            magnitude: 0.35,
            value: rms,
            label: 'diffusion_epoch',
          });
        }
      } else if (canon === 'market') {
        const interacted = new Uint8Array(N);
        for (let i = 0; i < N; i++) {
          if (interacted[i]) continue;
          grid.queryNeighbors(x[i], y[i], neighborScratch);
          for (let k = 0; k < neighborScratch.length; k++) {
            const j = neighborScratch[k];
            if (j <= i || interacted[j]) continue;
            const dx = x[j] - x[i];
            const dy = y[j] - y[i];
            if (dx * dx + dy * dy <= rInteractSq) {
              interacted[i] = 1;
              interacted[j] = 1;
              // Yard-sale / conservative exchange preserving w_i + w_j
              const stake = this.tradeFraction * Math.min(val[i], val[j]);
              if (stake > 1e-4) {
                const winnerIsI = prng.bool(0.5);
                const transfer = stake * prng.float(0.35, 1.0);
                const loserVal = winnerIsI ? val[j] : val[i];
                const actualTransfer = Math.min(transfer, Math.max(0, loserVal - 0.01));
                if (actualTransfer > 0) {
                  if (winnerIsI) {
                    val[i] += actualTransfer;
                    val[j] -= actualTransfer;
                  } else {
                    val[j] += actualTransfer;
                    val[i] -= actualTransfer;
                  }
                  if (actualTransfer >= this.initialWealth * 0.08) {
                    events.push({
                      type: 'merge',
                      frame: f,
                      x: (x[i] + x[j]) * 0.5,
                      y: (y[i] + y[j]) * 0.5,
                      entityA: i,
                      entityB: j,
                      magnitude: clamp(actualTransfer / this.initialWealth, 0.1, 1.0),
                      label: 'trade',
                    });
                  }
                }
              }
              break;
            }
          }
        }

        const lowCut = this.initialWealth * 0.55;
        const highCut = this.initialWealth * 1.45;
        for (let i = 0; i < N; i++) {
          state[i] = val[i] < lowCut ? 0 : val[i] > highCut ? 2 : 1;
        }

        if (f % epochStep === 0) {
          events.push({
            type: 'epoch',
            frame: f,
            x: 0,
            y: 0,
            magnitude: 0.4,
            label: 'market_epoch',
          });
        }
        if (!marketConvergedEmitted && f >= Math.floor(F * 0.75)) {
          marketConvergedEmitted = true;
          events.push({
            type: 'converge',
            frame: f,
            x: 0,
            y: 0,
            magnitude: 0.8,
            label: 'market_equilibrium',
          });
        }
      } else {
        // 'evolution': replicator payoff + fitness-based replacement
        // Payoff matrix for strategies 0..K-1 (cyclic / asymmetric fitness)
        const interacted = new Uint8Array(N);
        for (let i = 0; i < N; i++) {
          val[i] = clamp(val[i] - 0.004, 0.05, 2.5);
        }

        for (let i = 0; i < N; i++) {
          if (interacted[i]) continue;
          grid.queryNeighbors(x[i], y[i], neighborScratch);
          for (let k = 0; k < neighborScratch.length; k++) {
            const j = neighborScratch[k];
            if (j <= i || interacted[j]) continue;
            const dx = x[j] - x[i];
            const dy = y[j] - y[i];
            if (dx * dx + dy * dy <= rInteractSq) {
              interacted[i] = 1;
              interacted[j] = 1;
              const si = state[i];
              const sj = state[j];
              if (si === sj) {
                const coopBonus = si === 0 ? 0.09 : 0.03;
                val[i] = clamp(val[i] + coopBonus, 0.05, 2.5);
                val[j] = clamp(val[j] + coopBonus, 0.05, 2.5);
              } else if ((si - sj + stateCount) % stateCount === 1) {
                val[i] = clamp(val[i] + 0.14, 0.05, 2.5);
                val[j] = clamp(val[j] - 0.08, 0.05, 2.5);
              } else {
                val[j] = clamp(val[j] + 0.14, 0.05, 2.5);
                val[i] = clamp(val[i] - 0.08, 0.05, 2.5);
              }

              // Replicate dominant neighbor when fitness diverges strongly
              if (val[i] - val[j] > 0.35 && prng.bool(0.45)) {
                state[j] = prng.bool(this.mutationRate) ? prng.int(0, stateCount - 1) : state[i];
                val[j] = 1.0;
                events.push({
                  type: 'merge',
                  frame: f,
                  x: x[j],
                  y: y[j],
                  entityA: i,
                  entityB: j,
                  magnitude: 0.6,
                  label: 'replicate',
                });
              } else if (val[j] - val[i] > 0.35 && prng.bool(0.45)) {
                state[i] = prng.bool(this.mutationRate) ? prng.int(0, stateCount - 1) : state[j];
                val[i] = 1.0;
                events.push({
                  type: 'merge',
                  frame: f,
                  x: x[i],
                  y: y[i],
                  entityA: j,
                  entityB: i,
                  magnitude: 0.6,
                  label: 'replicate',
                });
              }
              break;
            }
          }
        }

        if (f % epochStep === 0) {
          events.push({
            type: 'epoch',
            frame: f,
            x: 0,
            y: 0,
            magnitude: 0.4,
            label: 'generation_epoch',
          });
        }
      }

      recordFrame(f);

      if (canon === 'evolution' && !evoConvergedEmitted) {
        const maxRatio = Math.max(...series[f].ratios);
        if (maxRatio >= 0.85 || f >= Math.floor(F * 0.85)) {
          evoConvergedEmitted = true;
          events.push({
            type: 'converge',
            frame: f,
            x: 0,
            y: 0,
            magnitude: 0.85,
            label: 'evolution_converged',
          });
        }
      }
    }

    this._series = Object.freeze(series);
    this._trace = new SimTrace({
      fps,
      durationInFrames: F,
      entityCount: N,
      channels: [...AGENT_SIM_CHANNELS],
      angleChannels: false,
      data,
      metaData,
      metaStride: 1,
      seed: this.seed,
      events,
    });

    return this._trace;
  }

  _ensureTrace() {
    if (!this._trace) {
      this.bake(this.durationInFrames);
    }
    return this._trace;
  }

  getStateCountsAtFrame(frame = 0) {
    const trace = this._ensureTrace();
    const f = trace._clampFrameIndex(frame);
    const entry = this._series[f];
    return {
      frame: entry.frame,
      time: entry.time,
      total: entry.total,
      counts: [...entry.counts],
      ratios: [...entry.ratios],
      byLabel: { ...entry.byLabel },
      meanValue: entry.meanValue,
      stdValue: entry.stdValue,
      rmsValue: entry.rmsValue,
      minValue: entry.minValue,
      maxValue: entry.maxValue,
    };
  }

  getAgentValuesAtFrame(frame = 0, channel = 'value') {
    const trace = this._ensureTrace();
    const chIdx = trace.getChannelIndex(channel);
    const readout = trace.sampleAtFrame(frame, { view: true });
    const out = new Float32Array(this.agentCount);
    for (let i = 0; i < this.agentCount; i++) {
      out[i] = readout.values[i * trace.stride + chIdx];
    }
    return out;
  }

  getSeriesHistory(upToFrame = this.durationInFrames - 1) {
    const trace = this._ensureTrace();
    const f = trace._clampFrameIndex(upToFrame);
    return this._series.slice(0, f + 1);
  }

  _resolveAgentIndex(idOrIdx) {
    if (typeof idOrIdx === 'number') {
      if (!Number.isInteger(idOrIdx) || idOrIdx < 0 || idOrIdx >= this.agentCount) {
        throw new RangeError(`Agent index ${idOrIdx} out of range [0, ${this.agentCount - 1}]`);
      }
      return idOrIdx;
    }
    if (typeof idOrIdx === 'string') {
      const s = idOrIdx.normalize('NFC').trim();
      const match = s.match(/^(?:agent_)?(\d+)$/);
      if (match) {
        const idx = Number(match[1]);
        if (Number.isInteger(idx) && idx >= 0 && idx < this.agentCount) {
          return idx;
        }
      }
      throw new RangeError(`Unknown AgentSim2D entity id "${idOrIdx}"`);
    }
    throw new TypeError(`AgentSim2D entity id must be a non-negative integer or string, got ${typeof idOrIdx}`);
  }

  getEntityWorldPosition(idOrIdx, frame = 0) {
    const trace = this._ensureTrace();
    const idx = this._resolveAgentIndex(idOrIdx);
    const readout = trace.sampleAtFrame(frame, { view: true });
    const lx = readout.values[idx * trace.stride + 0];
    const ly = readout.values[idx * trace.stride + 1];
    return transformPoint(this.getWorldMatrix(), lx, ly);
  }

  getLocalBounds() {
    return {
      x: normZero(-this.width * 0.5),
      y: normZero(-this.height * 0.5),
      width: normZero(this.width),
      height: normZero(this.height),
    };
  }

  getAuditSubBounds(frame = 0) {
    const trace = this._ensureTrace();
    const readout = trace.sampleAtFrame(frame, { view: true });
    const m = this.getWorldMatrix();
    const r = this.agentRadius;
    const boxes = new Array(this.agentCount);

    for (let i = 0; i < this.agentCount; i++) {
      const lx = readout.values[i * trace.stride + 0];
      const ly = readout.values[i * trace.stride + 1];
      const st = readout.metaValues ? readout.metaValues[i] : 0;
      const p1 = transformPoint(m, lx - r, ly - r);
      const p2 = transformPoint(m, lx + r, ly - r);
      const p3 = transformPoint(m, lx + r, ly + r);
      const p4 = transformPoint(m, lx - r, ly + r);
      const minX = Math.min(p1.x, p2.x, p3.x, p4.x);
      const minY = Math.min(p1.y, p2.y, p3.y, p4.y);
      const maxX = Math.max(p1.x, p2.x, p3.x, p4.x);
      const maxY = Math.max(p1.y, p2.y, p3.y, p4.y);

      boxes[i] = {
        id: `${this.id}_agent_${i}`,
        index: i,
        state: st,
        label: this.stateLabels[st] ?? `State ${st}`,
        x: normZero(minX),
        y: normZero(minY),
        width: normZero(Math.max(1, maxX - minX)),
        height: normZero(Math.max(1, maxY - minY)),
      };
    }

    return boxes;
  }

  bindSfx(target, opts = {}) {
    const trace = this._ensureTrace();
    if (!target || typeof target !== 'object') {
      throw new TypeError('AgentSim2D.bindSfx requires a Timeline, AudioEventGraph, or audio bridge');
    }
    if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('AgentSim2D.bindSfx opts must be an object');
    }

    const o = opts ?? {};
    const mergedOpts = { node: this, ...o };

    if (typeof target.sfx === 'function') {
      return trace.bindSfx(target, mergedOpts);
    }

    const width = o.width ?? LAYOUT.width;
    const height = o.height ?? LAYOUT.height;
    const maxPan = o.maxPan ?? DEFAULT_MAX_AUTO_PAN;
    const selfNode = this;
    const getCamera = () => o.camera ?? selfNode._stage?.camera ?? null;

    if (typeof target.addSfx === 'function') {
      const adapter = {
        width,
        height,
        sfx(cue, time, sfxOpts) {
          const t = sfxOpts?.at ?? time ?? 0;
          const pan = sfxOpts?.pan !== undefined
            ? sfxOpts.pan
            : (sfxOpts?.target
              ? computeSpatialPan(sfxOpts.target, getCamera(), { width, height, t, maxPan })
              : 0);
          target.addSfx({
            ...cue,
            pan,
            time: t,
          }, t);
        },
      };
      return trace.bindSfx(adapter, mergedOpts);
    }

    if (Array.isArray(target.sfxEvents)) {
      const adapter = {
        width,
        height,
        sfx(cue, time, sfxOpts) {
          const t = sfxOpts?.at ?? time ?? 0;
          const pan = sfxOpts?.pan !== undefined
            ? sfxOpts.pan
            : (sfxOpts?.target
              ? computeSpatialPan(sfxOpts.target, getCamera(), { width, height, t, maxPan })
              : 0);
          const ev = {
            time: t,
            preset: cue.preset,
            volume: cue.volume,
            pitch: cue.pitch,
            pan,
            label: cue.label,
          };
          if (cue.sampleId !== undefined) ev.sampleId = cue.sampleId;
          if (cue.reverb !== undefined) ev.reverb = cue.reverb;
          target.sfxEvents.push(ev);
        },
      };
      return trace.bindSfx(adapter, mergedOpts);
    }

    throw new TypeError('AgentSim2D.bindSfx target must expose .sfx(), .addSfx(), or .sfxEvents[]');
  }

  draw(ctx, t = 0, _stage = null) {
    const trace = this._ensureTrace();
    const rawTime = Number.isFinite(t) ? t : 0;
    const readout = trace.sampleAtTime(rawTime, { view: true });
    const fCurr = readout.frame;
    const halfW = this.width * 0.5;
    const halfH = this.height * 0.5;
    const stride = trace.stride;

    ctx.save();
    const baseAlpha = Number.isFinite(ctx.globalAlpha) ? ctx.globalAlpha : 1;

    // 1. Arena backdrop & crisp 1px Obsidian border
    if (this.bgColor) {
      ctx.fillStyle = this.bgColor;
      ctx.fillRect(-halfW, -halfH, this.width, this.height);
    }

    if (this.showGrid) {
      const step = Math.max(32, this.interactionRadius * 2);
      ctx.strokeStyle = this.gridColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let gx = -halfW + step; gx < halfW; gx += step) {
        ctx.moveTo(gx, -halfH);
        ctx.lineTo(gx, halfH);
      }
      for (let gy = -halfH + step; gy < halfH; gy += step) {
        ctx.moveTo(-halfW, gy);
        ctx.lineTo(halfW, gy);
      }
      ctx.stroke();
    }

    if (this.showBorder) {
      ctx.strokeStyle = this.borderColor;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(-halfW, -halfH, this.width, this.height);
    }

    // 2. Optional short deterministic trails from pre-baked trace history
    if (this.showTrails && fCurr > 0) {
      const startF = Math.max(0, fCurr - this.trailFrames);
      ctx.lineWidth = 1.25;
      ctx.lineCap = 'round';
      ctx.globalAlpha = baseAlpha * 0.22;
      for (let i = 0; i < this.agentCount; i++) {
        const st = readout.metaValues ? readout.metaValues[i] : 0;
        const color = this.stateColors[st % this.stateColors.length] ?? this.primaryColor;
        ctx.strokeStyle = color;
        ctx.beginPath();
        for (let ff = startF; ff <= fCurr; ff++) {
          const px = trace.readChannel(ff, i, 0);
          const py = trace.readChannel(ff, i, 1);
          if (ff === startF) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
      ctx.globalAlpha = baseAlpha;
    }

    // 3. Optional interaction links (within interactionRadius)
    if (this.showInteractions) {
      const rSq = this.interactionRadius * this.interactionRadius;
      ctx.strokeStyle = this.mutedColor;
      ctx.lineWidth = 0.75;
      ctx.globalAlpha = baseAlpha * 0.28;
      ctx.beginPath();
      for (let i = 0; i < this.agentCount; i++) {
        const ax = readout.values[i * stride + 0];
        const ay = readout.values[i * stride + 1];
        for (let j = i + 1; j < this.agentCount; j++) {
          const bx = readout.values[j * stride + 0];
          const by = readout.values[j * stride + 1];
          const dx = bx - ax;
          const dy = by - ay;
          if (dx * dx + dy * dy <= rSq) {
            ctx.moveTo(ax, ay);
            ctx.lineTo(bx, by);
          }
        }
      }
      ctx.stroke();
      ctx.globalAlpha = baseAlpha;
    }

    // 4. Optional velocity cues
    if (this.showVelocityCues) {
      ctx.strokeStyle = this.labelColor;
      ctx.lineWidth = 1;
      ctx.globalAlpha = baseAlpha * 0.5;
      ctx.beginPath();
      for (let i = 0; i < this.agentCount; i++) {
        const px = readout.values[i * stride + 0];
        const py = readout.values[i * stride + 1];
        const vx = readout.values[i * stride + 2];
        const vy = readout.values[i * stride + 3];
        ctx.moveTo(px, py);
        ctx.lineTo(px + vx * 0.08, py + vy * 0.08);
      }
      ctx.stroke();
      ctx.globalAlpha = baseAlpha;
    }

    // 5. Agents batched by discrete state for minimal state switches
    const r = this.agentRadius;
    const stateGroups = new Map();
    for (let i = 0; i < this.agentCount; i++) {
      const st = readout.metaValues ? readout.metaValues[i] : 0;
      let list = stateGroups.get(st);
      if (!list) {
        list = [];
        stateGroups.set(st, list);
      }
      list.push(i);
    }

    for (const [st, indices] of stateGroups.entries()) {
      const color = this.stateColors[st % this.stateColors.length] ?? this.primaryColor;
      ctx.fillStyle = color;
      ctx.beginPath();
      for (let k = 0; k < indices.length; k++) {
        const idx = indices[k];
        const px = readout.values[idx * stride + 0];
        const py = readout.values[idx * stride + 1];
        if (typeof ctx.arc === 'function') {
          ctx.moveTo(px + r, py);
          ctx.arc(px, py, r, 0, Math.PI * 2);
        } else {
          ctx.rect(px - r, py - r, r * 2, r * 2);
        }
      }
      ctx.fill();
    }

    // 6. Optional NFC title inside top-left inset
    if (this.title && typeof ctx.fillText === 'function') {
      this.title = normalizeNfc(this.title);
      ctx.fillStyle = this.labelColor;
      ctx.font = `600 ${this.fontSize}px ${resolveFontFamily(this.labelFontFamily, TYPOGRAPHY.sans)}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(this.title, -halfW + 14, -halfH + 12);
    }

    ctx.restore();
  }
}

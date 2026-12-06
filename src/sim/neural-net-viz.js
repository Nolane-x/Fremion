/**
 * Pre-Baked Deterministic MLP Training & Decision-Boundary Visualizer (`NeuralNetViz extends Node`)
 *
 * Pure-JS deterministic Multi-Layer Perceptron with Mulberry32-seeded Xavier/He initialization,
 * deterministic SGD+momentum / Adam training over 'xor' | 'circle' | 'spiral' | 'linear',
 * pre-baked into an immutable `SimTrace` (`this._trace` + non-enumerable `get trace()`).
 *
 * Composite Obsidian Editorial 3-panel layout:
 * 1. Left: 2D decision-boundary probability heatmap (alpha <= 0.38) + sample scatter
 * 2. Top-Right: Network topology graph (signed/magnitude-encoded weights + neuron activations)
 * 3. Bottom-Right: Live training loss & accuracy curve
 *
 * Constitutional laws:
 * - 100% browser-safe pure JS ESM (zero static `node:*`, `render/*`, `studio/*`, unseeded randomness, or wall-clock timers).
 * - All labels/strings normalized via `.normalize('NFC')`.
 * - Bundled typography & Obsidian Editorial palette (<= 2 chromatic accents).
 */

import { Node, transformPoint } from '../core/node.js';
import { PALETTE, TYPOGRAPHY, LAYOUT } from '../core/palette.js';
import { clamp, lerp } from '../core/easing.js';
import { createPrng, deriveSeed } from '../core/prng.js';
import { computeSpatialPan, DEFAULT_MAX_AUTO_PAN } from '../audio/spatial.js';
import { resolveFontFamily } from '../primitives/text-node.js';
import { SimTrace } from './sim-trace.js';

export const NN_DATASETS = Object.freeze([
  'xor',
  'circle',
  'spiral',
  'linear',
]);

export const NN_ACTIVATIONS = Object.freeze([
  'tanh',
  'relu',
  'sigmoid',
]);

export const NN_OPTIMIZERS = Object.freeze([
  'sgd',
  'adam',
]);

export const MAX_HEATMAP_ALPHA = 0.38;

const DATASET_SET = new Set(NN_DATASETS);
const ACTIVATION_SET = new Set(NN_ACTIVATIONS);
const OPTIMIZER_SET = new Set(NN_OPTIMIZERS);

function nfc(str) {
  return String(str ?? '').normalize('NFC');
}

function normZero(v) {
  return v === 0 ? 0 : v;
}

function validateLayers(layersOpt) {
  const layers = layersOpt ?? [2, 6, 6, 1];
  if (!Array.isArray(layers)) {
    throw new TypeError('NeuralNetViz layers must be an Array of integers');
  }
  if (layers.length < 2) {
    throw new RangeError(`NeuralNetViz layers must have length >= 2, got ${layers.length}`);
  }
  const out = new Array(layers.length);
  for (let i = 0; i < layers.length; i++) {
    const w = layers[i];
    if (!Number.isInteger(w) || w < 1 || w > 16) {
      throw new RangeError(`NeuralNetViz layers[${i}] must be an integer in [1, 16], got ${w}`);
    }
    out[i] = w;
  }
  if (out[0] !== 2) {
    throw new RangeError(`NeuralNetViz input layer layers[0] must be 2 for 2D datasets, got ${out[0]}`);
  }
  if (out[out.length - 1] !== 1) {
    throw new RangeError(`NeuralNetViz output layer layers[last] must be 1 for binary boundary, got ${out[out.length - 1]}`);
  }
  return Object.freeze(out);
}

function generateDataset(dataset, sampleCount, seed) {
  const prng = createPrng(deriveSeed(seed, `dataset_${dataset}`));
  const samples = new Array(sampleCount);

  if (dataset === 'linear') {
    for (let i = 0; i < sampleCount; i++) {
      const label = i % 2;
      const u = prng.float(-0.85, 0.85);
      const margin = prng.float(0.18, 0.82) * (label === 1 ? 1 : -1);
      // Diagonal separation along x + y = 0
      const x = clamp((u + margin) * 0.72 + prng.gaussian(0, 0.05), -0.98, 0.98);
      const y = clamp((-u + margin) * 0.72 + prng.gaussian(0, 0.05), -0.98, 0.98);
      samples[i] = { x, y, label };
    }
  } else if (dataset === 'xor') {
    for (let i = 0; i < sampleCount; i++) {
      const q = i % 4;
      const sx = q === 0 || q === 3 ? 1 : -1;
      const sy = q === 0 || q === 1 ? 1 : -1;
      const label = sx * sy > 0 ? 1 : 0;
      const x = clamp(sx * prng.float(0.18, 0.92) + prng.gaussian(0, 0.04), -0.98, 0.98);
      const y = clamp(sy * prng.float(0.18, 0.92) + prng.gaussian(0, 0.04), -0.98, 0.98);
      samples[i] = { x, y, label };
    }
  } else if (dataset === 'circle') {
    for (let i = 0; i < sampleCount; i++) {
      const label = i % 2;
      const r = label === 1 ? prng.float(0.05, 0.46) : prng.float(0.66, 0.95);
      const theta = prng.float(0, Math.PI * 2);
      const x = clamp(Math.cos(theta) * r + prng.gaussian(0, 0.025), -0.98, 0.98);
      const y = clamp(Math.sin(theta) * r + prng.gaussian(0, 0.025), -0.98, 0.98);
      samples[i] = { x, y, label };
    }
  } else if (dataset === 'spiral') {
    const half = Math.floor(sampleCount / 2);
    for (let i = 0; i < sampleCount; i++) {
      const label = i < half ? 0 : 1;
      const idx = label === 0 ? i : i - half;
      const denom = Math.max(1, (label === 0 ? half : sampleCount - half) - 1);
      const t = idx / denom;
      const r = 0.12 + 0.82 * t;
      const angle = t * Math.PI * 2.1 + label * Math.PI + prng.gaussian(0, 0.12);
      const x = clamp(Math.cos(angle) * r, -0.98, 0.98);
      const y = clamp(Math.sin(angle) * r, -0.98, 0.98);
      samples[i] = { x, y, label };
    }
  }

  return samples;
}

function activateHidden(z, fn) {
  if (fn === 'tanh') return Math.tanh(z);
  if (fn === 'relu') return z > 0 ? z : 0.01 * z; // smooth leaky-floor avoids dead ReLU collapse
  const cz = clamp(z, -30, 30);
  return 1 / (1 + Math.exp(-cz));
}

function activateHiddenDeriv(z, a, fn) {
  if (fn === 'tanh') return 1 - a * a;
  if (fn === 'relu') return z > 0 ? 1 : 0.01;
  return a * (1 - a);
}

function sigmoid(z) {
  const cz = clamp(z, -30, 30);
  return 1 / (1 + Math.exp(-cz));
}

function buildNetworkOffsets(layers) {
  const layerMeta = [];
  let paramCount = 0;
  for (let l = 0; l < layers.length - 1; l++) {
    const fanIn = layers[l];
    const fanOut = layers[l + 1];
    const wOffset = paramCount;
    const wCount = fanIn * fanOut;
    const bOffset = wOffset + wCount;
    const bCount = fanOut;
    paramCount += wCount + bCount;
    layerMeta.push({ l, fanIn, fanOut, wOffset, wCount, bOffset, bCount });
  }
  return { layerMeta, paramCount };
}

function forwardSample(x, y, params, layers, layerMeta, activation) {
  const acts = new Array(layers.length);
  const preActs = new Array(layers.length);
  acts[0] = [x, y];
  preActs[0] = [x, y];

  for (let m = 0; m < layerMeta.length; m++) {
    const meta = layerMeta[m];
    const prev = acts[m];
    const zArr = new Float64Array(meta.fanOut);
    const aArr = new Float64Array(meta.fanOut);
    const isOut = m === layerMeta.length - 1;

    for (let j = 0; j < meta.fanOut; j++) {
      let sum = params[meta.bOffset + j];
      const rowOff = meta.wOffset + j * meta.fanIn;
      for (let i = 0; i < meta.fanIn; i++) {
        sum += params[rowOff + i] * prev[i];
      }
      zArr[j] = sum;
      aArr[j] = isOut ? sigmoid(sum) : activateHidden(sum, activation);
    }
    preActs[m + 1] = zArr;
    acts[m + 1] = aArr;
  }

  return { prob: acts[layers.length - 1][0], acts, preActs };
}

function evaluateDatasetMetrics(samples, params, layers, layerMeta, activation) {
  let lossSum = 0;
  let correct = 0;
  const eps = 1e-7;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const { prob } = forwardSample(s.x, s.y, params, layers, layerMeta, activation);
    const p = clamp(prob, eps, 1 - eps);
    lossSum += -(s.label * Math.log(p) + (1 - s.label) * Math.log(1 - p));
    if ((p >= 0.5 ? 1 : 0) === s.label) {
      correct++;
    }
  }
  return {
    loss: lossSum / samples.length,
    accuracy: correct / samples.length,
  };
}

export class NeuralNetViz extends Node {
  constructor(opts = {}) {
    if (!opts || typeof opts !== 'object' || Array.isArray(opts)) {
      throw new TypeError('NeuralNetViz constructor requires an options object');
    }

    const rawDataset = opts.dataset ?? 'xor';
    if (typeof rawDataset !== 'string') {
      throw new TypeError(`NeuralNetViz dataset must be a string, got ${rawDataset === null ? 'null' : typeof rawDataset}`);
    }
    const dataset = rawDataset.normalize('NFC').trim().toLowerCase();
    if (!DATASET_SET.has(dataset)) {
      throw new RangeError(
        `NeuralNetViz unknown dataset "${rawDataset}". Expected one of: ${NN_DATASETS.join(', ')}`,
      );
    }

    const rawActivation = opts.activation ?? 'tanh';
    if (typeof rawActivation !== 'string') {
      throw new TypeError(`NeuralNetViz activation must be a string, got ${typeof rawActivation}`);
    }
    const activation = rawActivation.normalize('NFC').trim().toLowerCase();
    if (!ACTIVATION_SET.has(activation)) {
      throw new RangeError(
        `NeuralNetViz unknown activation "${rawActivation}". Expected one of: ${NN_ACTIVATIONS.join(', ')}`,
      );
    }

    const rawOptimizer = opts.optimizer ?? 'adam';
    if (typeof rawOptimizer !== 'string') {
      throw new TypeError(`NeuralNetViz optimizer must be a string, got ${typeof rawOptimizer}`);
    }
    const optimizer = rawOptimizer.normalize('NFC').trim().toLowerCase();
    if (!OPTIMIZER_SET.has(optimizer)) {
      throw new RangeError(
        `NeuralNetViz unknown optimizer "${rawOptimizer}". Expected one of: ${NN_OPTIMIZERS.join(', ')}`,
      );
    }

    const layers = validateLayers(opts.layers);

    const fps = opts.fps ?? LAYOUT.fps;
    if (typeof fps !== 'number' || !Number.isFinite(fps) || fps <= 0) {
      throw new RangeError(`NeuralNetViz fps must be finite > 0, got ${fps}`);
    }

    const durationInFrames = opts.durationInFrames ?? opts.epochs ?? 180;
    if (!Number.isInteger(durationInFrames) || durationInFrames < 2) {
      throw new RangeError(`NeuralNetViz durationInFrames must be an integer >= 2, got ${durationInFrames}`);
    }

    if (
      opts.stepsPerFrame !== undefined
      && opts.epochsPerFrame !== undefined
      && opts.stepsPerFrame !== opts.epochsPerFrame
    ) {
      throw new RangeError(
        `NeuralNetViz conflicting stepsPerFrame (${opts.stepsPerFrame}) and epochsPerFrame (${opts.epochsPerFrame})`,
      );
    }
    const stepsPerFrame = opts.stepsPerFrame ?? opts.epochsPerFrame ?? 4;
    if (!Number.isInteger(stepsPerFrame) || stepsPerFrame < 1) {
      throw new RangeError(`NeuralNetViz stepsPerFrame must be an integer >= 1, got ${stepsPerFrame}`);
    }

    const sampleCount = opts.sampleCount ?? 120;
    if (!Number.isInteger(sampleCount) || sampleCount < 16 || sampleCount > 500) {
      throw new RangeError(`NeuralNetViz sampleCount must be an integer in [16, 500], got ${sampleCount}`);
    }

    const defaultLr = optimizer === 'adam'
      ? (dataset === 'spiral' ? 0.045 : 0.04)
      : (dataset === 'spiral' ? 0.14 : 0.18);
    const learningRate = opts.learningRate ?? defaultLr;
    if (typeof learningRate !== 'number' || !Number.isFinite(learningRate) || learningRate <= 0) {
      throw new RangeError(`NeuralNetViz learningRate must be finite > 0, got ${learningRate}`);
    }

    const momentum = opts.momentum ?? 0.9;
    if (typeof momentum !== 'number' || !Number.isFinite(momentum) || momentum < 0 || momentum >= 1) {
      throw new RangeError(`NeuralNetViz momentum must be in [0, 1), got ${momentum}`);
    }

    const rawAlpha = opts.heatmapAlpha ?? 0.32;
    if (typeof rawAlpha !== 'number' || !Number.isFinite(rawAlpha) || rawAlpha < 0) {
      throw new RangeError(`NeuralNetViz heatmapAlpha must be a finite number >= 0, got ${rawAlpha}`);
    }
    const heatmapAlpha = Math.min(MAX_HEATMAP_ALPHA, rawAlpha);

    const gridRes = opts.gridRes ?? 24;
    if (!Number.isInteger(gridRes) || gridRes < 6 || gridRes > 64) {
      throw new RangeError(`NeuralNetViz gridRes must be an integer in [6, 64], got ${gridRes}`);
    }

    const seedRaw = opts.seed ?? 1337;
    if (typeof seedRaw !== 'number' || !Number.isFinite(seedRaw)) {
      throw new TypeError(`NeuralNetViz seed must be a finite number, got ${seedRaw}`);
    }
    const seed = seedRaw >>> 0;

    const width = opts.width ?? 1160;
    const height = opts.height ?? 560;
    if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0) {
      throw new RangeError(`NeuralNetViz width must be finite > 0, got ${width}`);
    }
    if (typeof height !== 'number' || !Number.isFinite(height) || height <= 0) {
      throw new RangeError(`NeuralNetViz height must be finite > 0, got ${height}`);
    }

    super({
      idPrefix: 'nnviz',
      ...opts,
      isTimeDependent: true,
    });
    this.isTimeDependent = true;

    this.dataset = dataset;
    this.layers = layers;
    this.activation = activation;
    this.optimizer = optimizer;
    this.fps = fps;
    this.durationInFrames = durationInFrames;
    this.stepsPerFrame = stepsPerFrame;
    this.sampleCount = sampleCount;
    this.learningRate = learningRate;
    this.momentum = momentum;
    this.heatmapAlpha = heatmapAlpha;
    this.gridRes = gridRes;
    this.seed = seed;
    this.width = width;
    this.height = height;
    this.fontFamily = resolveFontFamily(opts.fontFamily ?? 'mono', TYPOGRAPHY.mono);
    this._title = opts.title != null ? nfc(opts.title) : nfc(`MLP · ${dataset.toUpperCase()}`);
    Object.defineProperty(this, 'title', {
      enumerable: true,
      configurable: true,
      get() {
        return this._title;
      },
      set(val) {
        this._title = val != null ? nfc(val) : '';
      },
    });
    this.positiveColor = opts.positiveColor ?? PALETTE.accentAmber;
    this.negativeColor = opts.negativeColor ?? PALETTE.accentSlate;

    this._layout = this._computePanelLayout();
    this._networkSpec = buildNetworkOffsets(this.layers);
    this._samples = generateDataset(this.dataset, this.sampleCount, this.seed);
    this._neuronRadius = 11;
    this._neuronPositions = this._computeNeuronPositions();
    this._neuronIndexById = new Map(this._neuronPositions.map((n, idx) => [n.id, idx]));
    this._boundaryCache = new Map();
    this._trace = null;

    if (opts.autoBake !== false) {
      this.bake(this.durationInFrames);
    }
  }

  get trace() {
    return this._trace;
  }

  get epochsPerFrame() {
    return this.stepsPerFrame;
  }

  _computePanelLayout() {
    const pad = 24;
    const headerH = 44;
    const gap = 22;
    const halfW = this.width * 0.5;
    const halfH = this.height * 0.5;

    const contentTop = -halfH + headerH + 8;
    const contentH = this.height - headerH - pad - 8;
    const leftW = Math.round((this.width - pad * 2 - gap) * 0.44);
    const rightW = this.width - pad * 2 - gap - leftW;
    const leftX = -halfW + pad;
    const rightX = leftX + leftW + gap;

    const topRightH = Math.round((contentH - gap) * 0.58);
    const bottomRightH = contentH - gap - topRightH;

    return {
      heatmap: {
        x: normZero(leftX),
        y: normZero(contentTop),
        width: leftW,
        height: contentH,
      },
      topology: {
        x: normZero(rightX),
        y: normZero(contentTop),
        width: rightW,
        height: topRightH,
      },
      lossCurve: {
        x: normZero(rightX),
        y: normZero(contentTop + topRightH + gap),
        width: rightW,
        height: bottomRightH,
      },
    };
  }

  _computeNeuronPositions() {
    const box = this._layout.topology;
    const L = this.layers.length;
    const maxLayerCount = Math.max(1, ...this.layers);
    const headerClearance = Math.min(28, Math.max(20, box.height * 0.25));
    const bottomPad = Math.min(14, Math.max(6, box.height * 0.1));
    const availH = Math.max(4, box.height - headerClearance - bottomPad);
    const maxR = Math.min(11, Math.max(2.5, availH / Math.max(2, maxLayerCount * 2.2)));
    this._neuronRadius = maxR;

    const topY = box.y + headerClearance + maxR;
    const botY = Math.max(topY, box.y + box.height - bottomPad - maxR);
    const spanH = Math.max(0, botY - topY);

    const padX = Math.min(48, Math.max(16 + maxR, box.width * 0.12));
    const usableW = Math.max(0, box.width - padX * 2);
    const positions = [];

    for (let l = 0; l < L; l++) {
      const count = this.layers[l];
      const lx = box.x + padX + (L > 1 ? (l / (L - 1)) * usableW : usableW * 0.5);
      for (let j = 0; j < count; j++) {
        const frac = count > 1 ? j / (count - 1) : 0.5;
        const ly = count > 1 ? topY + frac * spanH : (topY + botY) * 0.5;
        positions.push({
          id: `L${l}_${j}`,
          layer: l,
          index: j,
          x: normZero(lx),
          y: normZero(ly),
        });
      }
    }
    return positions;
  }

  bake(durationInFramesOverride = null) {
    const frameCount = durationInFramesOverride ?? this.durationInFrames;
    if (!Number.isInteger(frameCount) || frameCount < 2) {
      throw new RangeError(`NeuralNetViz durationInFrames must be an integer >= 2, got ${frameCount}`);
    }
    this.durationInFrames = frameCount;

    const { layerMeta, paramCount } = this._networkSpec;
    const params = new Float64Array(paramCount);
    const prngInit = createPrng(deriveSeed(this.seed, `init_${this.dataset}_${this.activation}`));

    // Xavier (tanh/sigmoid) or He (relu) initialization
    for (const meta of layerMeta) {
      const std = this.activation === 'relu'
        ? Math.sqrt(2 / meta.fanIn)
        : Math.sqrt(1 / meta.fanIn);
      for (let k = 0; k < meta.wCount; k++) {
        params[meta.wOffset + k] = prngInit.gaussian(0, std);
      }
      for (let b = 0; b < meta.bCount; b++) {
        params[meta.bOffset + b] = 0;
      }
    }

    const grad = new Float64Array(paramCount);
    const vel = new Float64Array(paramCount);
    const mAdam = new Float64Array(paramCount);
    const vAdam = new Float64Array(paramCount);
    const beta1 = 0.9;
    const beta2 = 0.999;
    const adamEps = 1e-8;
    let adamT = 0;

    const stride = 2 + paramCount;
    const channels = ['loss', 'accuracy'];
    for (let p = 0; p < paramCount; p++) {
      channels.push(`p${p}`);
    }

    const data = new Float32Array(frameCount * stride);
    const events = [];
    this._boundaryCache.clear();

    const epochInterval = Math.max(1, Math.floor(frameCount / 12));
    let convergedFrame = -1;
    let initialLoss = null;
    const trainPrng = createPrng(deriveSeed(this.seed, 'train_shuffle'));
    const indices = Array.from({ length: this._samples.length }, (_, i) => i);

    const recordFrame = (f, metrics) => {
      const off = f * stride;
      data[off + 0] = metrics.loss;
      data[off + 1] = metrics.accuracy;
      for (let p = 0; p < paramCount; p++) {
        data[off + 2 + p] = params[p];
      }
    };

    // Frame 0: initial untrained snapshot
    const m0 = evaluateDatasetMetrics(this._samples, params, this.layers, layerMeta, this.activation);
    initialLoss = m0.loss;
    recordFrame(0, m0);

    for (let f = 1; f < frameCount; f++) {
      for (let step = 0; step < this.stepsPerFrame; step++) {
        grad.fill(0);
        const batchOrder = trainPrng.shuffle(indices);
        const batchSize = Math.min(this._samples.length, Math.max(16, Math.floor(this._samples.length * 0.5)));

        for (let bIdx = 0; bIdx < batchSize; bIdx++) {
          const s = this._samples[batchOrder[bIdx]];
          const { prob, acts, preActs } = forwardSample(
            s.x,
            s.y,
            params,
            this.layers,
            layerMeta,
            this.activation,
          );

          // Output layer delta (sigmoid + BCE)
          let delta = new Float64Array([prob - s.label]);

          for (let m = layerMeta.length - 1; m >= 0; m--) {
            const meta = layerMeta[m];
            const prevAct = acts[m];
            const prevDelta = m > 0 ? new Float64Array(meta.fanIn) : null;

            for (let j = 0; j < meta.fanOut; j++) {
              const dj = delta[j];
              grad[meta.bOffset + j] += dj;
              const rowOff = meta.wOffset + j * meta.fanIn;
              for (let i = 0; i < meta.fanIn; i++) {
                grad[rowOff + i] += dj * prevAct[i];
                if (prevDelta) {
                  prevDelta[i] += dj * params[rowOff + i];
                }
              }
            }

            if (prevDelta) {
              const prevZ = preActs[m];
              const prevA = acts[m];
              for (let i = 0; i < meta.fanIn; i++) {
                prevDelta[i] *= activateHiddenDeriv(prevZ[i], prevA[i], this.activation);
              }
              delta = prevDelta;
            }
          }
        }

        const invBatch = 1 / batchSize;
        adamT++;
        const biasCorr1 = 1 - Math.pow(beta1, adamT);
        const biasCorr2 = 1 - Math.pow(beta2, adamT);

        for (let p = 0; p < paramCount; p++) {
          const g = clamp(grad[p] * invBatch, -5, 5);
          if (this.optimizer === 'adam') {
            mAdam[p] = beta1 * mAdam[p] + (1 - beta1) * g;
            vAdam[p] = beta2 * vAdam[p] + (1 - beta2) * g * g;
            const mHat = mAdam[p] / biasCorr1;
            const vHat = vAdam[p] / biasCorr2;
            params[p] -= (this.learningRate * mHat) / (Math.sqrt(vHat) + adamEps);
          } else {
            vel[p] = this.momentum * vel[p] - this.learningRate * g;
            params[p] += vel[p];
          }
        }
      }

      const metrics = evaluateDatasetMetrics(this._samples, params, this.layers, layerMeta, this.activation);
      recordFrame(f, metrics);

      if (f % epochInterval === 0) {
        const drop = clamp((initialLoss - metrics.loss) / Math.max(0.1, initialLoss), 0, 1);
        events.push({
          type: 'epoch',
          frame: f,
          x: 0,
          y: 0,
          magnitude: 0.25 + 0.65 * drop,
          value: clamp(1 - metrics.loss, 0, 1),
          pitchStep: Math.round(metrics.accuracy * 8),
          step: f,
        });
      }

      if (convergedFrame === -1 && metrics.accuracy >= 0.92 && f >= Math.floor(frameCount * 0.2)) {
        convergedFrame = f;
        events.push({
          type: 'converge',
          frame: f,
          x: 0,
          y: 0,
          magnitude: 0.9,
          value: 1,
          pitchStep: 9,
          step: f,
        });
      }
    }

    if (convergedFrame === -1) {
      events.push({
        type: 'converge',
        frame: frameCount - 1,
        x: 0,
        y: 0,
        magnitude: 0.8,
        value: clamp(data[(frameCount - 1) * stride + 1], 0, 1),
        pitchStep: 7,
        step: frameCount - 1,
      });
    }

    this._trace = new SimTrace({
      fps: this.fps,
      durationInFrames: frameCount,
      entityCount: 1,
      channels,
      data,
      events,
      seed: this.seed,
    });
    return this._trace;
  }

  _clampFrame(frame) {
    if (typeof frame !== 'number' || !Number.isFinite(frame)) {
      throw new RangeError(`NeuralNetViz frame must be a finite number, got ${frame}`);
    }
    if (!this._trace) {
      throw new RangeError('NeuralNetViz has not been baked yet');
    }
    return clamp(Math.round(frame), 0, this._trace.frameCount - 1);
  }

  getLossAtFrame(frame = 0) {
    const f = this._clampFrame(frame);
    return this._trace.readChannel(f, 0, 'loss');
  }

  getAccuracyAtFrame(frame = 0) {
    const f = this._clampFrame(frame);
    return this._trace.readChannel(f, 0, 'accuracy');
  }

  getParamsAtFrame(frame = 0) {
    const f = this._clampFrame(frame);
    const readout = this._trace.sampleAtFrame(f, { view: true });
    return readout.values.slice(2);
  }

  getHeatmapGridAtFrame(frame = 0) {
    const f = this._clampFrame(frame);
    if (this._boundaryCache.has(f)) {
      return this._boundaryCache.get(f);
    }
    const params = this.getParamsAtFrame(f);
    const res = this.gridRes;
    const grid = new Float32Array(res * res);
    const { layerMeta } = this._networkSpec;

    for (let gy = 0; gy < res; gy++) {
      const ny = 1 - ((gy + 0.5) / res) * 2;
      for (let gx = 0; gx < res; gx++) {
        const nx = ((gx + 0.5) / res) * 2 - 1;
        const { prob } = forwardSample(nx, ny, params, this.layers, layerMeta, this.activation);
        grid[gy * res + gx] = prob;
      }
    }
    const entry = Object.freeze({
      frame: f,
      gridRes: res,
      maxAlpha: this.heatmapAlpha,
      values: grid,
    });
    this._boundaryCache.set(f, entry);
    return entry;
  }

  getNetworkStateAtFrame(frame = 0) {
    const f = this._clampFrame(frame);
    const params = this.getParamsAtFrame(f);
    const probe = this._samples[f % this._samples.length];
    const { acts } = forwardSample(
      probe.x,
      probe.y,
      params,
      this.layers,
      this._networkSpec.layerMeta,
      this.activation,
    );
    return {
      frame: f,
      loss: this.getLossAtFrame(f),
      accuracy: this.getAccuracyAtFrame(f),
      layers: this.layers,
      activations: acts.map((a) => Array.from(a)),
      params,
    };
  }

  getEntityWorldPosition(id, frame = 0) {
    this._clampFrame(frame);
    let idx = -1;
    if (typeof id === 'number') {
      if (!Number.isInteger(id) || id < 0 || id >= this._neuronPositions.length) {
        throw new RangeError(`NeuralNetViz neuron index ${id} out of range [0, ${this._neuronPositions.length - 1}]`);
      }
      idx = id;
    } else if (typeof id === 'string') {
      const key = nfc(id).trim();
      if (this._neuronIndexById.has(key)) {
        idx = this._neuronIndexById.get(key);
      } else {
        const asInt = Number(key);
        if (Number.isInteger(asInt) && asInt >= 0 && asInt < this._neuronPositions.length) {
          idx = asInt;
        }
      }
    } else {
      throw new TypeError(`NeuralNetViz.getEntityWorldPosition id must be string or integer, got ${typeof id}`);
    }

    if (idx < 0 || idx >= this._neuronPositions.length) {
      throw new RangeError(`NeuralNetViz unknown entity id "${id}"`);
    }
    const pos = this._neuronPositions[idx];
    return transformPoint(this.getWorldMatrix(), pos.x, pos.y);
  }

  getLocalBounds() {
    return {
      x: normZero(-this.width * 0.5),
      y: normZero(-this.height * 0.5),
      width: this.width,
      height: this.height,
    };
  }

  getAuditSubBounds(_frame = 0) {
    const mat = this.getWorldMatrix();
    const entries = [
      ['heatmap', 'Decision Boundary', this._layout.heatmap],
      ['topology', 'Network Topology', this._layout.topology],
      ['loss-curve', 'Loss Curve', this._layout.lossCurve],
    ];
    return entries.map(([id, label, rect]) => {
      const p1 = transformPoint(mat, rect.x, rect.y);
      const p2 = transformPoint(mat, rect.x + rect.width, rect.y);
      const p3 = transformPoint(mat, rect.x + rect.width, rect.y + rect.height);
      const p4 = transformPoint(mat, rect.x, rect.y + rect.height);
      const minX = Math.min(p1.x, p2.x, p3.x, p4.x);
      const minY = Math.min(p1.y, p2.y, p3.y, p4.y);
      const maxX = Math.max(p1.x, p2.x, p3.x, p4.x);
      const maxY = Math.max(p1.y, p2.y, p3.y, p4.y);
      const worldBounds = {
        x: normZero(minX),
        y: normZero(minY),
        width: normZero(Math.max(0, maxX - minX)),
        height: normZero(Math.max(0, maxY - minY)),
      };
      const localBounds = { ...rect };
      return {
        id,
        label: nfc(label),
        x: worldBounds.x,
        y: worldBounds.y,
        width: worldBounds.width,
        height: worldBounds.height,
        bounds: localBounds,
        localBounds,
        worldBounds,
      };
    });
  }

  bindSfx(target, opts = {}) {
    if (!this._trace) {
      throw new RangeError('NeuralNetViz must be baked before calling bindSfx');
    }
    const mergedOpts = {
      pitchMode: 'pentatonic',
      minIntervalSec: 0.05,
      node: this,
      ...opts,
    };

    if (target && typeof target.sfx === 'function') {
      return this._trace.bindSfx(target, mergedOpts);
    }

    const width = opts.width ?? LAYOUT.width;
    const height = opts.height ?? LAYOUT.height;
    const maxPan = opts.maxPan ?? DEFAULT_MAX_AUTO_PAN;
    const selfNode = this;
    const getCamera = () => opts.camera ?? selfNode._stage?.camera ?? null;
    const resolvePan = (sOpts, time) => {
      if (Number.isFinite(sOpts?.pan)) return clamp(sOpts.pan, -1, 1);
      if (sOpts?.target) {
        return computeSpatialPan(sOpts.target, getCamera(), { width, height, t: time, maxPan });
      }
      return 0;
    };

    if (target && typeof target.addSfx === 'function') {
      const bridgeAdapter = {
        width,
        height,
        sfx(cue, timeOrOpts, maybeOpts = {}) {
          const time = typeof timeOrOpts === 'number' ? timeOrOpts : (cue?.at ?? 0);
          const sOpts = typeof timeOrOpts === 'object' && timeOrOpts !== null ? timeOrOpts : maybeOpts;
          const pan = resolvePan(sOpts, time);
          target.addSfx({ ...cue, time, pan }, time);
          return this;
        },
      };
      return this._trace.bindSfx(bridgeAdapter, mergedOpts);
    }

    if (target && typeof target === 'object' && Array.isArray(target.sfxEvents)) {
      const graphAdapter = {
        width,
        height,
        sfx(cue, timeOrOpts, maybeOpts = {}) {
          const time = typeof timeOrOpts === 'number' ? timeOrOpts : (cue?.at ?? 0);
          const sOpts = typeof timeOrOpts === 'object' && timeOrOpts !== null ? timeOrOpts : maybeOpts;
          const pan = resolvePan(sOpts, time);
          target.sfxEvents.push({
            time,
            preset: cue.preset,
            volume: cue.volume,
            pitch: cue.pitch,
            pan,
            seed: deriveSeed(mergedOpts.seed ?? 1337, `nn_${target.sfxEvents.length}`),
            label: cue.label,
          });
          return this;
        },
      };
      return this._trace.bindSfx(graphAdapter, mergedOpts);
    }

    throw new TypeError('NeuralNetViz.bindSfx requires a Timeline instance (.sfx()), audio bridge (.addSfx()), or AudioEventGraph ({ sfxEvents })');
  }

  draw(ctx, t = 0, _stage = null) {
    if (!this._trace || !ctx) return;
    const tSafe = Number.isFinite(t) ? t : 0;
    const readout = this._trace.sampleAtTime(tSafe, { view: true });
    const f = readout.frame;
    const params = readout.values.subarray(2);
    const loss = readout.values[0];
    const acc = readout.values[1];

    const halfW = this.width * 0.5;
    const halfH = this.height * 0.5;
    const monoFont = resolveFontFamily(this.fontFamily, TYPOGRAPHY.mono);

    ctx.save();
    ctx.fillStyle = PALETTE.bgElevated;
    ctx.strokeStyle = PALETTE.inkFaint;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(-halfW, -halfH, this.width, this.height, 10);
    ctx.fill();
    ctx.stroke();

    // Header
    ctx.fillStyle = PALETTE.inkPure;
    ctx.font = `600 18px ${monoFont}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(nfc(this.title), -halfW + 24, -halfH + 26);

    ctx.fillStyle = PALETTE.inkMuted;
    ctx.font = `500 14px ${monoFont}`;
    ctx.textAlign = 'right';
    ctx.fillText(
      nfc(`Kỷ nguyên: ${f}/${this._trace.frameCount - 1}  Loss: ${loss.toFixed(4)}  Độ chính xác: ${(acc * 100).toFixed(1)}%`),
      halfW - 24,
      -halfH + 26,
    );

    this._drawHeatmapPanel(ctx, f, monoFont);
    this._drawTopologyPanel(ctx, f, params, monoFont);
    this._drawLossCurvePanel(ctx, f, monoFont);

    ctx.restore();
  }

  _drawHeatmapPanel(ctx, frame, monoFont) {
    const box = this._layout.heatmap;
    const grid = this.getHeatmapGridAtFrame(frame);
    const res = grid.gridRes;

    ctx.save();
    const baseAlpha = ctx.globalAlpha ?? 1;
    ctx.fillStyle = PALETTE.bg;
    ctx.strokeStyle = PALETTE.inkFaint;
    ctx.lineWidth = 1;
    ctx.fillRect(box.x, box.y, box.width, box.height);
    ctx.strokeRect(box.x, box.y, box.width, box.height);

    const cellW = box.width / res;
    const cellH = box.height / res;
    const maxA = Math.min(MAX_HEATMAP_ALPHA, this.heatmapAlpha);

    for (let gy = 0; gy < res; gy++) {
      for (let gx = 0; gx < res; gx++) {
        const p = grid.values[gy * res + gx];
        const conf = Math.abs(p - 0.5) * 2;
        const alpha = clamp(conf * maxA, 0, MAX_HEATMAP_ALPHA);
        if (alpha <= 0.005) continue;
        ctx.globalAlpha = baseAlpha * alpha;
        ctx.fillStyle = p >= 0.5 ? this.positiveColor : this.negativeColor;
        ctx.fillRect(box.x + gx * cellW, box.y + gy * cellH, cellW + 0.5, cellH + 0.5);
      }
    }
    ctx.globalAlpha = baseAlpha;

    // Sample scatter points
    for (let i = 0; i < this._samples.length; i++) {
      const s = this._samples[i];
      const px = box.x + ((s.x + 1) * 0.5) * box.width;
      const py = box.y + ((1 - s.y) * 0.5) * box.height;
      ctx.fillStyle = s.label === 1 ? this.positiveColor : this.negativeColor;
      ctx.strokeStyle = PALETTE.inkPure;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.arc(px, py, 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    ctx.fillStyle = PALETTE.ink;
    ctx.font = `500 12px ${monoFont}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(nfc('Biên quyết định 2D'), box.x + 10, box.y + 8);
    ctx.restore();
  }

  _drawTopologyPanel(ctx, frame, params, monoFont) {
    const box = this._layout.topology;
    const { layerMeta } = this._networkSpec;
    const probe = this._samples[frame % this._samples.length];
    const { acts } = forwardSample(probe.x, probe.y, params, this.layers, layerMeta, this.activation);

    ctx.save();
    const baseAlpha = ctx.globalAlpha ?? 1;
    ctx.fillStyle = PALETTE.bg;
    ctx.strokeStyle = PALETTE.inkFaint;
    ctx.lineWidth = 1;
    ctx.fillRect(box.x, box.y, box.width, box.height);
    ctx.strokeRect(box.x, box.y, box.width, box.height);

    // Precompute layer start offsets into _neuronPositions
    const layerStart = new Array(this.layers.length);
    let accCount = 0;
    for (let l = 0; l < this.layers.length; l++) {
      layerStart[l] = accCount;
      accCount += this.layers[l];
    }

    // Weighted edges
    for (const meta of layerMeta) {
      for (let j = 0; j < meta.fanOut; j++) {
        const dst = this._neuronPositions[layerStart[meta.l + 1] + j];
        const rowOff = meta.wOffset + j * meta.fanIn;
        for (let i = 0; i < meta.fanIn; i++) {
          const src = this._neuronPositions[layerStart[meta.l] + i];
          const w = params[rowOff + i];
          const mag = Math.abs(w);
          ctx.strokeStyle = mag < 0.15
            ? PALETTE.inkFaint
            : w >= 0
              ? this.positiveColor
              : this.negativeColor;
          ctx.globalAlpha = baseAlpha * clamp(0.18 + mag * 0.45, 0.15, 0.92);
          ctx.lineWidth = clamp(0.75 + mag * 1.4, 0.75, 4.0);
          ctx.beginPath();
          ctx.moveTo(src.x, src.y);
          ctx.lineTo(dst.x, dst.y);
          ctx.stroke();
        }
      }
    }
    ctx.globalAlpha = baseAlpha;

    // Neurons
    const r = this._neuronRadius ?? 11;
    for (let l = 0; l < this.layers.length; l++) {
      for (let j = 0; j < this.layers[l]; j++) {
        const pos = this._neuronPositions[layerStart[l] + j];
        const aVal = acts[l][j];
        const normA = (l === 0 || this.activation === 'tanh') ? clamp((aVal + 1) * 0.5, 0, 1) : clamp(aVal, 0, 1);
        ctx.fillStyle = normA >= 0.5 ? this.positiveColor : PALETTE.bgSubtle;
        ctx.strokeStyle = PALETTE.inkPure;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(pos.x, pos.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    ctx.fillStyle = PALETTE.ink;
    ctx.font = `500 12px ${monoFont}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(nfc(`Kiến trúc [${this.layers.join('-')}] · ${this.activation}`), box.x + 10, box.y + 8);
    ctx.restore();
  }

  _drawLossCurvePanel(ctx, frame, monoFont) {
    const box = this._layout.lossCurve;
    const total = this._trace.frameCount;

    ctx.save();
    ctx.fillStyle = PALETTE.bg;
    ctx.strokeStyle = PALETTE.inkFaint;
    ctx.lineWidth = 1;
    ctx.fillRect(box.x, box.y, box.width, box.height);
    ctx.strokeRect(box.x, box.y, box.width, box.height);

    const padX = 28;
    const padY = 26;
    const plotW = Math.max(20, box.width - padX * 2);
    const plotH = Math.max(20, box.height - padY * 2);
    const x0 = box.x + padX;
    const y0 = box.y + padY;

    // Gridlines
    ctx.strokeStyle = PALETTE.inkFaint;
    ctx.lineWidth = 1;
    for (let g = 0; g <= 2; g++) {
      const gy = y0 + (g / 2) * plotH;
      ctx.beginPath();
      ctx.moveTo(x0, gy);
      ctx.lineTo(x0 + plotW, gy);
      ctx.stroke();
    }

    let maxLoss = 0.05;
    for (let i = 0; i < total; i++) {
      const lVal = this._trace.readChannel(i, 0, 'loss');
      if (lVal > maxLoss) maxLoss = lVal;
    }

    ctx.strokeStyle = this.positiveColor;
    ctx.lineWidth = 2.25;
    ctx.beginPath();
    for (let i = 0; i <= frame; i++) {
      const lVal = this._trace.readChannel(i, 0, 'loss');
      const px = x0 + (total > 1 ? (i / (total - 1)) * plotW : 0);
      const py = y0 + plotH - clamp(lVal / maxLoss, 0, 1) * plotH;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    ctx.fillStyle = PALETTE.ink;
    ctx.font = `500 12px ${monoFont}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(nfc('Hàm mất mát (BCE Loss)'), box.x + 10, box.y + 8);
    ctx.restore();
  }
}

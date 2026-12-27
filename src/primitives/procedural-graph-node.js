/**
 * Fremion — Procedural Graph Scene Node (`W13-M8` / `ADR-074`, Pillar 6B)
 *
 * Bridges the strictly acyclic `ProceduralGraphEngine` (`src/core/procedural-graph.js`)
 * and bounded Wave 13 M7 simulation engines (`FluidSim2D`, `ClothMesh2D`, `SoftBody2D`,
 * `VoronoiFracture2D`) into a first-class Stage `Node` with Canvas2D rendering, bounds,
 * seek invariance, and lightweight state snapshotting.
 *
 * Constitutional invariants:
 * - 100% browser-safe pure JS ESM (`Node >= 22`), zero `node:*`, `src/render/*`, or `src/studio/*`.
 * - Zero unseeded Math RNG, wall-clock timers, `ctx.filter`, or `.localeCompare()`.
 * - Strict `.normalize('NFC')` on all user-facing strings.
 * - Simulation engines & caches live on `_`-prefixed fields so `Node.captureInitialState()`
 *   and `Node.copy()` never clone megabyte simulation buffers.
 */

import { Node, quantizeFrame } from '../core/node.js';
import { PALETTE } from '../core/palette.js';
import {
  GRAPH_SCHEMA_VERSION,
  ProceduralGraphEngine,
  validateProceduralGraphSpec,
} from '../core/procedural-graph.js';
import { FluidSim2D } from '../sim/fluid-sim-2d.js';
import {
  ClothMesh2D,
  SoftBody2D,
  VoronoiFracture2D,
} from '../sim/cloth-soft-voronoi.js';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_SIM_CACHE_ENTRIES = 16;

const NODE_OPT_KEYS = new Set([
  'id',
  'idPrefix',
  'name',
  'graph',
  'operators',
  'strictOperators',
  'width',
  'height',
  'seed',
  'fps',
  'stroke',
  'fill',
  'accentColor',
  'strokeWidth',
  'opacity',
  'visible',
  'x',
  'y',
  'rotation',
  'scaleX',
  'scaleY',
  'zIndex',
  'parallax',
  'meta',
]);

const DEFAULT_POLYGON_VERTICES = Object.freeze([
  Object.freeze({ x: -120, y: -90 }),
  Object.freeze({ x: 120, y: -90 }),
  Object.freeze({ x: 120, y: 90 }),
  Object.freeze({ x: -120, y: 90 }),
]);

function nfc(val) {
  return val === undefined || val === null ? '' : String(val).normalize('NFC');
}

function normZero(n) {
  return Object.is(n, -0) || n === 0 ? 0 : n;
}

function compareCodeUnit(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val) || ArrayBuffer.isView(val)) {
    return false;
  }
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function assertSafeObject(raw, allowedSet, label) {
  if (!isPlainObject(raw)) {
    throw new TypeError(`${label} must be a plain object`);
  }
  if (Object.getOwnPropertySymbols(raw).length > 0) {
    throw new RangeError(`${label} must not contain Symbol keys`);
  }
  const seenNfc = new Set();
  for (const key of Object.getOwnPropertyNames(raw)) {
    const desc = Object.getOwnPropertyDescriptor(raw, key);
    if (desc.get !== undefined || desc.set !== undefined) {
      throw new TypeError(`Accessor property "${key}" is not allowed in ${label}`);
    }
    if (!desc.enumerable) {
      throw new RangeError(`Non-enumerable key "${key}" is not allowed in ${label}`);
    }
    const normKey = nfc(key);
    if (FORBIDDEN_KEYS.has(key) || FORBIDDEN_KEYS.has(normKey)) {
      throw new RangeError(`Forbidden prototype key "${key}" in ${label}`);
    }
    if (seenNfc.has(normKey)) {
      throw new RangeError(`Duplicate NFC-normalized key "${normKey}" in ${label}`);
    }
    seenNfc.add(normKey);
    if (allowedSet && !allowedSet.has(normKey)) {
      throw new RangeError(`Unknown key "${key}" in ${label}`);
    }
  }
}

function assertFiniteRange(val, min, max, label) {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new RangeError(`${label} must be a finite number, got ${val}`);
  }
  if (val < min || val > max) {
    throw new RangeError(`${label} must be in [${min}, ${max}], got ${val}`);
  }
  return normZero(val);
}

function assertSeedUint32(val, label) {
  if (typeof val !== 'number' || !Number.isInteger(val) || val < 0 || val > 0xffffffff) {
    throw new RangeError(`${label} must be an integer in [0, 4294967295], got ${val}`);
  }
  return normZero(val);
}

function assertColorString(val, label) {
  if (typeof val !== 'string') {
    throw new TypeError(`${label} must be a string color`);
  }
  const clean = nfc(val).trim();
  if (!clean) {
    throw new RangeError(`${label} must be a non-empty color string`);
  }
  return clean;
}

function canonicalKey(value) {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  const t = typeof value;
  if (t === 'number') return Number.isNaN(value) ? 'NaN' : String(normZero(value));
  if (t === 'boolean' || t === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalKey(v)).join(',')}]`;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort(compareCodeUnit);
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalKey(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(String(value));
}

function getOrCreateCachedSim(cache, key, factory) {
  if (!(cache instanceof Map)) return factory();
  if (cache.has(key)) {
    const hit = cache.get(key);
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const created = factory();
  cache.set(key, created);
  while (cache.size > MAX_SIM_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    cache.delete(oldest);
  }
  return created;
}

function finiteOr(val, fallback) {
  return typeof val === 'number' && Number.isFinite(val) ? normZero(val) : fallback;
}

function assertSafeJsonValue(val, label, seen = new WeakSet(), depth = 0) {
  if (depth > 64) {
    throw new RangeError(`${label} exceeds maximum nesting depth (64)`);
  }
  if (val === null || val === undefined) return;
  const t = typeof val;
  if (t === 'boolean' || t === 'number' || t === 'string') return;
  if (t !== 'object') {
    throw new TypeError(`${label} must contain JSON-safe values only, got ${t}`);
  }
  if (seen.has(val)) {
    throw new RangeError(`Circular reference detected in ${label}`);
  }
  seen.add(val);
  try {
    if (Array.isArray(val)) {
      if (Object.getOwnPropertySymbols(val).length > 0) {
        throw new RangeError(`${label} array must not contain Symbol keys`);
      }
      for (const key of Object.getOwnPropertyNames(val)) {
        if (key === 'length') continue;
        const desc = Object.getOwnPropertyDescriptor(val, key);
        if (desc.get !== undefined || desc.set !== undefined) {
          throw new TypeError(`Accessor property "${key}" is not allowed in ${label}`);
        }
        if (!desc.enumerable) {
          throw new RangeError(`Non-enumerable key "${key}" is not allowed in ${label}`);
        }
        const normKey = nfc(key);
        if (FORBIDDEN_KEYS.has(key) || FORBIDDEN_KEYS.has(normKey)) {
          throw new RangeError(`Forbidden prototype key "${key}" in ${label}`);
        }
        assertSafeJsonValue(val[key], `${label}[${key}]`, seen, depth + 1);
      }
      return;
    }
    assertSafeObject(val, null, label);
    for (const key of Object.keys(val)) {
      assertSafeJsonValue(val[key], `${label}.${key}`, seen, depth + 1);
    }
  } finally {
    seen.delete(val);
  }
}

function cloneJsonPlain(val) {
  if (val === null || val === undefined || typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map((item) => cloneJsonPlain(item));
  const out = {};
  for (const key of Object.keys(val).sort(compareCodeUnit)) {
    out[key] = cloneJsonPlain(val[key]);
  }
  return out;
}

function assertEngineOperatorsAvailable(engine, engSpec, operators) {
  if (!Array.isArray(engSpec?.nodes)) return;
  for (const n of engSpec.nodes) {
    if (!n || typeof n.op !== 'string') continue;
    if (engine.hasOperator(n.op) && !Object.hasOwn(operators, n.op)) {
      throw new Error(
        `ProceduralGraphNode cannot copy custom operator "${n.op}" registered only on the external ProceduralGraphEngine; pass it via opts.operators`,
      );
    }
  }
}

function createEmptyGraphSpec(seed = 1337, fps = 60) {
  return {
    schemaVersion: GRAPH_SCHEMA_VERSION,
    id: 'procedural_graph_node',
    name: 'Procedural Graph',
    seed,
    fps,
    nodes: [],
    edges: [],
  };
}

function toSerializablePort(p, isInput) {
  return {
    name: p.name,
    type: p.type,
    ...(isInput && p.multiple ? { multiple: true } : (isInput && p.type === 'array' && !p.acceptsMultiple ? { multiple: false } : {})),
    ...(p.optional ? { optional: true } : {}),
    ...(isInput && Object.hasOwn(p, 'default') ? { default: p.default } : {}),
  };
}

function toSerializableGraphSpec(validated, overrides = {}) {
  return cloneJsonPlain({
    schemaVersion: validated.schemaVersion,
    id: validated.id,
    name: validated.name,
    ...(validated.label ? { label: validated.label } : {}),
    seed: overrides.seed !== undefined ? overrides.seed : validated.seed,
    fps: overrides.fps !== undefined ? overrides.fps : validated.fps,
    nodes: validated.nodes.map((n) => ({
      id: n.id,
      op: n.op,
      ...(n.label ? { label: n.label } : {}),
      params: n.params,
      inputs: n.inputs.map((p) => toSerializablePort(p, true)),
      outputs: n.outputs.map((p) => toSerializablePort(p, false)),
      enabled: n.enabled,
      ...(n.metadata ? { metadata: n.metadata } : {}),
    })),
    edges: validated.edges.map((e) => ({
      id: e.id,
      fromNode: e.fromNode,
      fromPort: e.fromPort,
      toNode: e.toNode,
      toPort: e.toPort,
      order: e.order,
      ...(e.label ? { label: e.label } : {}),
    })),
    ...(validated.metadata ? { metadata: validated.metadata } : {}),
  });
}

/**
 * Create a pure injected operator registry wrapping Wave 13 M7 math & simulation primitives.
 * Each call gets its own bounded instance-local `_simCache` Map (zero module-global mutable state).
 */
export function createDefaultProceduralGraphOperators({ enableCache = true } = {}) {
  const simCache = enableCache ? new Map() : null;

  return {
    constNumber: {
      label: 'Constant Number',
      inputs: [],
      outputs: [{ name: 'value', type: 'number' }],
      eval(_inputs, params) {
        return { value: finiteOr(params?.value, 0) };
      },
    },
    constVec2: {
      label: 'Constant Vec2',
      inputs: [],
      outputs: [{ name: 'value', type: 'vec2' }],
      eval(_inputs, params) {
        return {
          value: {
            x: finiteOr(params?.x, 0),
            y: finiteOr(params?.y, 0),
          },
        };
      },
    },
    constColor: {
      label: 'Constant Color',
      inputs: [],
      outputs: [{ name: 'value', type: 'color' }],
      eval(_inputs, params) {
        const raw = typeof params?.color === 'string' && params.color.trim()
          ? nfc(params.color).trim()
          : PALETTE.ink;
        return { value: raw };
      },
    },
    mathAdd: {
      label: 'Math Add',
      inputs: [
        { name: 'a', type: 'number', optional: true, default: 0 },
        { name: 'b', type: 'number', optional: true, default: 0 },
      ],
      outputs: [{ name: 'value', type: 'number' }],
      eval(inputs, params) {
        const a = inputs?.a !== undefined ? finiteOr(inputs.a, 0) : finiteOr(params?.a, 0);
        const b = inputs?.b !== undefined ? finiteOr(inputs.b, 0) : finiteOr(params?.b, 0);
        return { value: normZero(a + b) };
      },
    },
    mathMul: {
      label: 'Math Multiply',
      inputs: [
        { name: 'a', type: 'number', optional: true, default: 1 },
        { name: 'b', type: 'number', optional: true, default: 1 },
      ],
      outputs: [{ name: 'value', type: 'number' }],
      eval(inputs, params) {
        const a = inputs?.a !== undefined ? finiteOr(inputs.a, 1) : finiteOr(params?.a, 1);
        const b = inputs?.b !== undefined ? finiteOr(inputs.b, 1) : finiteOr(params?.b, 1);
        return { value: normZero(a * b) };
      },
    },
    waveSine: {
      label: 'Wave Sine Oscillator',
      frameDependent: true,
      inputs: [
        { name: 'amplitude', type: 'number', optional: true },
        { name: 'frequency', type: 'number', optional: true },
        { name: 'phase', type: 'number', optional: true },
        { name: 'offset', type: 'number', optional: true },
      ],
      outputs: [{ name: 'value', type: 'number' }],
      eval(inputs, params, ctx) {
        const amp = inputs?.amplitude !== undefined ? finiteOr(inputs.amplitude, 1) : finiteOr(params?.amplitude, 1);
        const freq = inputs?.frequency !== undefined ? finiteOr(inputs.frequency, 1) : finiteOr(params?.frequency, 1);
        const phase = inputs?.phase !== undefined ? finiteOr(inputs.phase, 0) : finiteOr(params?.phase, 0);
        const offset = inputs?.offset !== undefined ? finiteOr(inputs.offset, 0) : finiteOr(params?.offset, 0);
        const t = ctx.frame / ctx.fps;
        return { value: normZero(offset + amp * Math.sin(2 * Math.PI * freq * t + phase)) };
      },
    },
    polygonRing: {
      label: 'Polygon Ring',
      inputs: [
        { name: 'sides', type: 'number', optional: true },
        { name: 'radius', type: 'number', optional: true },
        { name: 'cx', type: 'number', optional: true },
        { name: 'cy', type: 'number', optional: true },
        { name: 'rotation', type: 'number', optional: true },
      ],
      outputs: [{ name: 'geometry', type: 'geometry' }],
      eval(inputs, params) {
        const rawSides = inputs?.sides !== undefined ? finiteOr(inputs.sides, 6) : finiteOr(params?.sides, 6);
        const sides = Math.max(3, Math.min(128, Math.round(rawSides)));
        const radius = Math.max(1, Math.min(4096, inputs?.radius !== undefined ? finiteOr(inputs.radius, 80) : finiteOr(params?.radius, 80)));
        const cx = inputs?.cx !== undefined ? finiteOr(inputs.cx, 0) : finiteOr(params?.cx, 0);
        const cy = inputs?.cy !== undefined ? finiteOr(inputs.cy, 0) : finiteOr(params?.cy, 0);
        const rot = inputs?.rotation !== undefined ? finiteOr(inputs.rotation, 0) : finiteOr(params?.rotation, 0);
        const vertices = [];
        for (let i = 0; i < sides; i += 1) {
          const ang = rot + (Math.PI * 2 * i) / sides;
          vertices.push({
            x: normZero(cx + Math.cos(ang) * radius),
            y: normZero(cy + Math.sin(ang) * radius),
          });
        }
        return {
          geometry: {
            kind: 'polygon',
            closed: true,
            vertices,
            ...(typeof params?.stroke === 'string' && params.stroke.trim() ? { stroke: nfc(params.stroke).trim() } : {}),
            ...(typeof params?.fill === 'string' && params.fill.trim() ? { fill: nfc(params.fill).trim() } : {}),
          },
        };
      },
    },
    fluidSim2D: {
      label: 'Stable Fluids 2D',
      stateful: true,
      frameDependent: true,
      inputs: [
        { name: 'exposure', type: 'number', optional: true },
        { name: 'accentWeight', type: 'number', optional: true },
        { name: 'showVelocity', type: 'boolean', optional: true },
      ],
      outputs: [{ name: 'field', type: 'field' }],
      eval(inputs, params, ctx) {
        const p = params ?? {};
        const simCfg = {
          nx: p.nx !== undefined ? p.nx : 48,
          ny: p.ny !== undefined ? p.ny : 32,
          fps: ctx.fps,
          maxFrame: p.maxFrame !== undefined ? p.maxFrame : 3600,
          jacobiIters: p.jacobiIters !== undefined ? p.jacobiIters : 20,
          vorticity: p.vorticity !== undefined ? p.vorticity : 1.5,
          velocityDissipation: p.velocityDissipation !== undefined ? p.velocityDissipation : 0.992,
          densityDissipation: p.densityDissipation !== undefined ? p.densityDissipation : 0.985,
          seed: p.seed !== undefined ? p.seed : ctx.seed,
          emitters: Array.isArray(p.emitters) ? p.emitters : [{
            x: 0.5,
            y: 0.65,
            radius: 0.12,
            vx: 0,
            vy: -45,
            density: 1.8,
            swirl: 8,
            startFrame: 0,
            endFrame: 3600,
          }],
          ...(Array.isArray(p.impulses) ? { impulses: p.impulses } : {}),
        };
        const cacheKey = `fluid:${ctx.nodeId}:${canonicalKey(simCfg)}`;
        const sim = getOrCreateCachedSim(simCache, cacheKey, () => new FluidSim2D(simCfg));
        const clampedFrame = Math.max(0, Math.min(sim.maxFrame, ctx.frame));
        const evalRes = sim.evaluateAtFrame(clampedFrame, { copy: false });
        const renderOpts = {
          width: sim.nx,
          height: sim.ny,
          exposure: Math.max(0.05, Math.min(10, inputs?.exposure !== undefined ? finiteOr(inputs.exposure, 1.0) : finiteOr(p.exposure, 1.0))),
          accentWeight: Math.max(0, Math.min(1, inputs?.accentWeight !== undefined ? finiteOr(inputs.accentWeight, 0.25) : finiteOr(p.accentWeight, 0.25))),
          accentColor: typeof p.accentColor === 'string' && p.accentColor.trim() ? nfc(p.accentColor).trim() : PALETTE.accentSlate,
          showVelocity: inputs?.showVelocity !== undefined ? Boolean(inputs.showVelocity) : p.showVelocity === true,
          transparentBg: true,
        };
        const rgba = sim.renderToRgbaBuffer(clampedFrame, renderOpts);
        return {
          field: {
            kind: 'fluidField2D',
            frame: clampedFrame,
            width: sim.nx,
            height: sim.ny,
            hash: evalRes.hash,
            divergence: evalRes.divergence,
            rgba,
          },
        };
      },
    },
    clothMesh2D: {
      label: 'Cloth Mesh 2D',
      frameDependent: true,
      inputs: [
        { name: 'windX', type: 'number', optional: true },
        { name: 'windY', type: 'number', optional: true },
      ],
      outputs: [{ name: 'mesh', type: 'mesh' }],
      eval(inputs, params, ctx) {
        const p = params ?? {};
        const windObj = isPlainObject(p.wind) ? { ...p.wind } : { x: 0, y: 0, gustAmp: 0, gustFreq: 1.5, turbulence: 0 };
        if (inputs?.windX !== undefined) windObj.x = finiteOr(inputs.windX, windObj.x ?? 0);
        if (inputs?.windY !== undefined) windObj.y = finiteOr(inputs.windY, windObj.y ?? 0);
        const cfg = {
          cols: p.cols !== undefined ? p.cols : 8,
          rows: p.rows !== undefined ? p.rows : 6,
          x: p.x !== undefined ? p.x : -84,
          y: p.y !== undefined ? p.y : -70,
          spacingX: p.spacingX !== undefined ? p.spacingX : 24,
          spacingY: p.spacingY !== undefined ? p.spacingY : 24,
          fps: ctx.fps,
          durationInFrames: p.durationInFrames !== undefined ? p.durationInFrames : 300,
          seed: p.seed !== undefined ? p.seed : ctx.seed,
          wind: windObj,
          ...(p.gravity !== undefined ? { gravity: p.gravity } : {}),
          ...(p.floorY !== undefined ? { floorY: p.floorY } : {}),
          ...(Array.isArray(p.pinnedIndices) ? { pinnedIndices: p.pinnedIndices } : {}),
        };
        const cacheKey = `cloth:${ctx.nodeId}:${canonicalKey(cfg)}`;
        const sim = getOrCreateCachedSim(simCache, cacheKey, () => new ClothMesh2D(cfg));
        const f = Math.max(0, Math.min(sim.durationInFrames - 1, ctx.frame));
        const state = sim.evaluateAtFrame(f);
        return {
          mesh: {
            kind: 'clothMesh2D',
            frame: state.frame,
            cols: state.cols,
            rows: state.rows,
            vertexCount: state.vertexCount,
            positions: state.positions,
            pinnedIndices: state.pinnedIndices.slice(),
            edges: state.edges.map((e) => [e[0], e[1]]),
            hash: state.hash,
          },
        };
      },
    },
    softBody2D: {
      label: 'Soft Body 2D',
      frameDependent: true,
      inputs: [
        { name: 'pressureRatio', type: 'number', optional: true },
      ],
      outputs: [{ name: 'mesh', type: 'mesh' }],
      eval(inputs, params, ctx) {
        const p = params ?? {};
        const cfg = {
          cx: p.cx !== undefined ? p.cx : 0,
          cy: p.cy !== undefined ? p.cy : -40,
          radius: p.radius !== undefined ? p.radius : 60,
          vertexCount: p.vertexCount !== undefined ? p.vertexCount : 16,
          fps: ctx.fps,
          durationInFrames: p.durationInFrames !== undefined ? p.durationInFrames : 300,
          pressureRatio: inputs?.pressureRatio !== undefined
            ? Math.max(0.1, Math.min(3.0, finiteOr(inputs.pressureRatio, 1.0)))
            : (p.pressureRatio !== undefined ? p.pressureRatio : 1.0),
          floorY: p.floorY !== undefined ? p.floorY : 120,
          seed: p.seed !== undefined ? p.seed : ctx.seed,
          ...(Array.isArray(p.vertices) ? { vertices: p.vertices } : {}),
        };
        const cacheKey = `soft:${ctx.nodeId}:${canonicalKey(cfg)}`;
        const sim = getOrCreateCachedSim(simCache, cacheKey, () => new SoftBody2D(cfg));
        const f = Math.max(0, Math.min(sim.durationInFrames - 1, ctx.frame));
        const state = sim.evaluateAtFrame(f);
        return {
          mesh: {
            kind: 'softBody2D',
            frame: state.frame,
            vertexCount: state.vertexCount,
            positions: state.positions,
            area: state.area,
            restArea: state.restArea,
            hash: state.hash,
          },
        };
      },
    },
    voronoiFracture2D: {
      label: 'Voronoi Fracture 2D',
      frameDependent: true,
      inputs: [
        { name: 'fractureFrame', type: 'number', optional: true },
        { name: 'impulseSpeed', type: 'number', optional: true },
      ],
      outputs: [{ name: 'geometry', type: 'geometry' }],
      eval(inputs, params, ctx) {
        const p = params ?? {};
        const duration = p.durationInFrames !== undefined ? p.durationInFrames : 300;
        const rawFf = inputs?.fractureFrame !== undefined
          ? Math.round(finiteOr(inputs.fractureFrame, 0))
          : (p.fractureFrame !== undefined ? p.fractureFrame : 0);
        const cfg = {
          polygon: Array.isArray(p.polygon) ? p.polygon : DEFAULT_POLYGON_VERTICES.map((v) => ({ ...v })),
          siteCount: p.siteCount !== undefined ? p.siteCount : 10,
          fps: ctx.fps,
          durationInFrames: duration,
          fractureFrame: Math.max(0, Math.min(duration - 1, rawFf)),
          impulseSpeed: inputs?.impulseSpeed !== undefined
            ? Math.max(0, Math.min(5000, finiteOr(inputs.impulseSpeed, 220)))
            : (p.impulseSpeed !== undefined ? p.impulseSpeed : 220),
          seed: p.seed !== undefined ? p.seed : ctx.seed,
          ...(Array.isArray(p.sites) ? { sites: p.sites } : {}),
          ...(p.floorY !== undefined ? { floorY: p.floorY } : {}),
          ...(p.gravity !== undefined ? { gravity: p.gravity } : {}),
        };
        const cacheKey = `voronoi:${ctx.nodeId}:${canonicalKey(cfg)}`;
        const sim = getOrCreateCachedSim(simCache, cacheKey, () => new VoronoiFracture2D(cfg));
        const f = Math.max(0, Math.min(sim.durationInFrames - 1, ctx.frame));
        const state = sim.evaluateAtFrame(f);
        return {
          geometry: {
            kind: 'voronoiFracture2D',
            frame: state.frame,
            fractured: state.fractured,
            shardCount: state.shardCount,
            shards: state.shards.map((s) => ({
              id: s.id,
              cx: s.cx,
              cy: s.cy,
              angle: s.angle,
              area: s.area,
              worldVertices: s.worldVertices.map((v) => ({ x: v.x, y: v.y })),
            })),
            hash: state.hash,
          },
        };
      },
    },
  };
}

/**
 * Stateless frozen default operator registry (safe to pass directly to `ProceduralGraphEngine`).
 */
export const DEFAULT_GRAPH_OPERATORS = Object.freeze(
  createDefaultProceduralGraphOperators({ enableCache: false }),
);

export const PROCEDURAL_GRAPH_NODE_RESERVED_PREFIX = '__fm_graph_sidecar_';

/**
 * Stage `Node` executing a deterministic `ProceduralGraphEngine` network and drawing
 * evaluated fields, cloth/soft-body meshes, Voronoi fracture shards, and polygon geometry
 * purely on Canvas2D (zero `ctx.filter`).
 */
export class ProceduralGraphNode extends Node {
  constructor(opts = {}) {
    if (opts !== undefined && opts !== null) {
      assertSafeObject(opts, NODE_OPT_KEYS, 'ProceduralGraphNode.opts');
    }
    const o = opts ?? {};
    const nodeOpts = {};
    if (o.id !== undefined) {
      if (typeof o.id !== 'string') throw new TypeError('ProceduralGraphNode.id must be a string');
      nodeOpts.id = nfc(o.id);
    }
    if (o.idPrefix !== undefined) {
      if (typeof o.idPrefix !== 'string') throw new TypeError('ProceduralGraphNode.idPrefix must be a string');
      nodeOpts.idPrefix = nfc(o.idPrefix);
    }
    if (o.x !== undefined) nodeOpts.x = assertFiniteRange(o.x, -1e6, 1e6, 'ProceduralGraphNode.x');
    if (o.y !== undefined) nodeOpts.y = assertFiniteRange(o.y, -1e6, 1e6, 'ProceduralGraphNode.y');
    if (o.rotation !== undefined) nodeOpts.rotation = assertFiniteRange(o.rotation, -1e6, 1e6, 'ProceduralGraphNode.rotation');
    if (o.scaleX !== undefined) nodeOpts.scaleX = assertFiniteRange(o.scaleX, -1e3, 1e3, 'ProceduralGraphNode.scaleX');
    if (o.scaleY !== undefined) nodeOpts.scaleY = assertFiniteRange(o.scaleY, -1e3, 1e3, 'ProceduralGraphNode.scaleY');
    if (o.opacity !== undefined) nodeOpts.opacity = assertFiniteRange(o.opacity, 0, 1, 'ProceduralGraphNode.opacity');
    if (o.visible !== undefined) {
      if (typeof o.visible !== 'boolean') {
        throw new TypeError('ProceduralGraphNode.visible must be a boolean');
      }
      nodeOpts.visible = o.visible;
    }
    if (o.zIndex !== undefined) nodeOpts.zIndex = assertFiniteRange(o.zIndex, -1e6, 1e6, 'ProceduralGraphNode.zIndex');
    if (o.parallax !== undefined) nodeOpts.parallax = assertFiniteRange(o.parallax, 0, 10, 'ProceduralGraphNode.parallax');
    if (o.meta !== undefined) {
      assertSafeJsonValue(o.meta, 'ProceduralGraphNode.meta');
      if (!isPlainObject(o.meta)) throw new TypeError('ProceduralGraphNode.meta must be a plain object');
      nodeOpts.meta = cloneJsonPlain(o.meta);
    }

    super(nodeOpts);
    this.type = 'ProceduralGraphNode';
    this.isTimeDependent = true;

    if (o.name !== undefined && typeof o.name !== 'string') {
      throw new TypeError('ProceduralGraphNode.name must be a string');
    }
    this.name = o.name !== undefined ? nfc(o.name).trim() : 'Procedural Graph';
    this.width = o.width !== undefined ? assertFiniteRange(o.width, 1, 4096, 'ProceduralGraphNode.width') : 640;
    this.height = o.height !== undefined ? assertFiniteRange(o.height, 1, 4096, 'ProceduralGraphNode.height') : 360;
    this.seed = o.seed !== undefined ? assertSeedUint32(o.seed, 'ProceduralGraphNode.seed') : 1337;
    this.fps = o.fps !== undefined ? assertFiniteRange(o.fps, 1, 240, 'ProceduralGraphNode.fps') : 60;
    this.stroke = o.stroke !== undefined ? assertColorString(o.stroke, 'ProceduralGraphNode.stroke') : PALETTE.ink;
    this.fill = o.fill !== undefined ? assertColorString(o.fill, 'ProceduralGraphNode.fill') : PALETTE.bgElevated;
    this.accentColor = o.accentColor !== undefined
      ? assertColorString(o.accentColor, 'ProceduralGraphNode.accentColor')
      : PALETTE.accentAmber;
    this.strokeWidth = o.strokeWidth !== undefined
      ? assertFiniteRange(o.strokeWidth, 0, 64, 'ProceduralGraphNode.strokeWidth')
      : 1.5;

    // `_`-prefixed runtime internals stay excluded from Node._capturePropSnapshot() and Node.copy().
    const defaultOps = createDefaultProceduralGraphOperators({ enableCache: true });
    let customOps = null;
    if (o.operators !== undefined && o.operators !== null) {
      assertSafeObject(o.operators, null, 'ProceduralGraphNode.operators');
      customOps = { ...o.operators };
    }
    this._customOperators = customOps;
    this._operators = customOps ? { ...defaultOps, ...customOps } : defaultOps;
    this._strictOperators = o.strictOperators === true;

    if (o.graph instanceof ProceduralGraphEngine) {
      const engSpec = o.graph.toJSON();
      assertEngineOperatorsAvailable(o.graph, engSpec, this._operators);
      if (o.seed === undefined) this.seed = engSpec.seed;
      if (o.fps === undefined) this.fps = engSpec.fps;
      this._graphSpec = cloneJsonPlain({ ...engSpec, seed: this.seed, fps: this.fps });
      this._engine = new ProceduralGraphEngine(this._graphSpec, {
        operators: this._operators,
        seed: this.seed,
        fps: this.fps,
        strictOperators: this._strictOperators,
      });
    } else if (o.graph !== undefined && o.graph !== null) {
      const validated = validateProceduralGraphSpec(o.graph, {
        operators: this._operators,
        strictOperators: this._strictOperators,
      });
      this._graphSpec = toSerializableGraphSpec(validated, {
        seed: o.seed !== undefined ? this.seed : validated.seed,
        fps: o.fps !== undefined ? this.fps : validated.fps,
      });
      if (o.seed === undefined) this.seed = validated.seed;
      if (o.fps === undefined) this.fps = validated.fps;
      this._engine = new ProceduralGraphEngine(this._graphSpec, {
        operators: this._operators,
        seed: this.seed,
        fps: this.fps,
        strictOperators: this._strictOperators,
      });
    } else {
      this._graphSpec = createEmptyGraphSpec(this.seed, this.fps);
      this._engine = new ProceduralGraphEngine(this._graphSpec, {
        operators: this._operators,
        seed: this.seed,
        fps: this.fps,
        strictOperators: this._strictOperators,
      });
    }

    this._graphHash = this._engine.getGraphHash();
    this._lastFrame = null;
    this._lastSeed = null;
    this._lastFps = null;
    this._lastEval = null;
    this._fluidCanvas = null;
    this._fluidCtx = null;
    this._fluidCanvasW = 0;
    this._fluidCanvasH = 0;
  }

  getGraphHash() {
    return this._graphHash;
  }

  getGraphSpec() {
    return cloneJsonPlain(this._graphSpec);
  }

  getEvalOrder() {
    return this._engine.getEvalOrder();
  }

  setGraph(graphSpec) {
    if (graphSpec instanceof ProceduralGraphEngine) {
      const engSpec = graphSpec.toJSON();
      assertEngineOperatorsAvailable(graphSpec, engSpec, this._operators);
      this.seed = engSpec.seed;
      this.fps = engSpec.fps;
      this._graphSpec = cloneJsonPlain(engSpec);
      this._engine = new ProceduralGraphEngine(this._graphSpec, {
        operators: this._operators,
        seed: this.seed,
        fps: this.fps,
        strictOperators: this._strictOperators,
      });
    } else {
      const validated = validateProceduralGraphSpec(graphSpec, {
        operators: this._operators,
        strictOperators: this._strictOperators,
      });
      const nextSeed = Object.hasOwn(graphSpec, 'seed') && graphSpec.seed !== undefined ? validated.seed : this.seed;
      const nextFps = Object.hasOwn(graphSpec, 'fps') && graphSpec.fps !== undefined ? validated.fps : this.fps;
      this.seed = nextSeed;
      this.fps = nextFps;
      this._graphSpec = toSerializableGraphSpec(validated, {
        seed: this.seed,
        fps: this.fps,
      });
      this._engine = new ProceduralGraphEngine(this._graphSpec, {
        operators: this._operators,
        seed: this.seed,
        fps: this.fps,
        strictOperators: this._strictOperators,
      });
    }
    this._graphHash = this._engine.getGraphHash();
    this._lastFrame = null;
    this._lastSeed = null;
    this._lastFps = null;
    this._lastEval = null;
    this.invalidateBounds?.();
    return this;
  }

  evaluateAtFrame(frame = 0) {
    if (typeof frame !== 'number' || !Number.isFinite(frame) || !Number.isInteger(frame) || frame < 0) {
      throw new RangeError(`ProceduralGraphNode.evaluateAtFrame requires a non-negative integer frame, got ${frame}`);
    }
    const cleanFrame = normZero(frame);
    if (this._lastEval && this._lastFrame === cleanFrame && this._lastSeed === this.seed && this._lastFps === this.fps) {
      return this._lastEval;
    }
    const res = this._engine.evaluate(cleanFrame, {
      seed: this.seed,
      fps: this.fps,
    });
    this._lastFrame = cleanFrame;
    this._lastSeed = this.seed;
    this._lastFps = this.fps;
    this._lastEval = res;
    return res;
  }

  getLocalBounds() {
    return {
      x: normZero(-this.width * 0.5),
      y: normZero(-this.height * 0.5),
      width: normZero(this.width),
      height: normZero(this.height),
    };
  }

  _ensureFluidSurface(w, h) {
    if (this._fluidCanvas && this._fluidCanvasW === w && this._fluidCanvasH === h) {
      return { canvas: this._fluidCanvas, ctx: this._fluidCtx };
    }
    let canvas = null;
    if (typeof OffscreenCanvas === 'function') {
      canvas = new OffscreenCanvas(w, h);
    } else if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
    } else {
      return null;
    }
    const fCtx = canvas.getContext('2d');
    if (!fCtx || typeof fCtx.putImageData !== 'function') return null;
    this._fluidCanvas = canvas;
    this._fluidCtx = fCtx;
    this._fluidCanvasW = w;
    this._fluidCanvasH = h;
    return { canvas, ctx: fCtx };
  }

  _drawFluidField(ctx, field) {
    const surface = this._ensureFluidSurface(field.width, field.height);
    if (!surface || typeof ctx.drawImage !== 'function') return;
    const pixels = field.rgba instanceof Uint8ClampedArray
      ? field.rgba
      : new Uint8ClampedArray(field.rgba);
    let imgData;
    if (typeof ImageData === 'function') {
      imgData = new ImageData(pixels, field.width, field.height);
    } else if (typeof surface.ctx.createImageData === 'function') {
      imgData = surface.ctx.createImageData(field.width, field.height);
      imgData.data.set(pixels);
    } else {
      return;
    }
    surface.ctx.putImageData(imgData, 0, 0);
    ctx.drawImage(
      surface.canvas,
      -this.width * 0.5,
      -this.height * 0.5,
      this.width,
      this.height,
    );
  }

  _drawClothMesh(ctx, mesh) {
    const pos = mesh.positions;
    if (!pos || !Array.isArray(mesh.edges)) return;
    if (this.strokeWidth > 0) {
      ctx.strokeStyle = this.stroke;
      ctx.lineWidth = this.strokeWidth;
      ctx.beginPath();
      for (let i = 0; i < mesh.edges.length; i += 1) {
        const [a, b] = mesh.edges[i];
        ctx.moveTo(pos[a * 2], pos[a * 2 + 1]);
        ctx.lineTo(pos[b * 2], pos[b * 2 + 1]);
      }
      ctx.stroke();
    }

    if (Array.isArray(mesh.pinnedIndices) && mesh.pinnedIndices.length > 0) {
      ctx.fillStyle = this.accentColor;
      for (let i = 0; i < mesh.pinnedIndices.length; i += 1) {
        const idx = mesh.pinnedIndices[i];
        ctx.beginPath();
        ctx.arc(pos[idx * 2], pos[idx * 2 + 1], 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  _drawSoftBody(ctx, mesh) {
    const pos = mesh.positions;
    const count = mesh.vertexCount;
    if (!pos || count < 3) return;
    ctx.beginPath();
    ctx.moveTo(pos[0], pos[1]);
    for (let i = 1; i < count; i += 1) {
      ctx.lineTo(pos[i * 2], pos[i * 2 + 1]);
    }
    ctx.closePath();
    ctx.fillStyle = this.fill;
    ctx.fill();
    if (this.strokeWidth > 0) {
      ctx.strokeStyle = this.stroke;
      ctx.lineWidth = this.strokeWidth;
      ctx.stroke();
    }
  }

  _drawVoronoiFracture(ctx, geom) {
    const shards = geom.shards;
    if (!Array.isArray(shards)) return;
    if (this.strokeWidth > 0) {
      ctx.lineWidth = this.strokeWidth;
    }
    for (let i = 0; i < shards.length; i += 1) {
      const verts = shards[i].worldVertices;
      if (!Array.isArray(verts) || verts.length < 3) continue;
      ctx.beginPath();
      ctx.moveTo(verts[0].x, verts[0].y);
      for (let j = 1; j < verts.length; j += 1) {
        ctx.lineTo(verts[j].x, verts[j].y);
      }
      ctx.closePath();
      ctx.fillStyle = this.fill;
      ctx.fill();
      if (this.strokeWidth > 0) {
        ctx.strokeStyle = geom.fractured ? this.accentColor : this.stroke;
        ctx.stroke();
      }
    }
  }

  _drawPolygon(ctx, geom) {
    const verts = geom.vertices;
    if (!Array.isArray(verts) || verts.length < 2) return;
    ctx.beginPath();
    ctx.moveTo(verts[0].x, verts[0].y);
    for (let i = 1; i < verts.length; i += 1) {
      ctx.lineTo(verts[i].x, verts[i].y);
    }
    if (geom.closed !== false) ctx.closePath();
    if (geom.fill) {
      ctx.fillStyle = geom.fill;
      ctx.fill();
    }
    if (this.strokeWidth > 0) {
      ctx.strokeStyle = geom.stroke || this.stroke;
      ctx.lineWidth = this.strokeWidth;
      ctx.stroke();
    }
  }

  draw(ctx, t = 0, _stage = null) {
    if (!this.visible || this.opacity <= 0) return;
    const rawFrame = Number.isFinite(t) ? quantizeFrame(t * this.fps, this.fps) : 0;
    const frame = Math.max(0, rawFrame);
    const evalResult = this.evaluateAtFrame(frame);
    const order = evalResult.evalOrder;

    // Two-pass draw: render raster fluid fields first, then crisp vector/mesh overlays.
    const fluidFields = [];
    const overlays = [];
    for (let i = 0; i < order.length; i += 1) {
      const nodeOut = evalResult.outputs[order[i]];
      if (!nodeOut || typeof nodeOut !== 'object') continue;
      for (const portName of Object.keys(nodeOut)) {
        const val = nodeOut[portName];
        if (!val || typeof val !== 'object') continue;
        if (val.kind === 'fluidField2D') {
          fluidFields.push(val);
        } else if (
          val.kind === 'clothMesh2D'
          || val.kind === 'softBody2D'
          || val.kind === 'voronoiFracture2D'
          || val.kind === 'polygon'
        ) {
          overlays.push(val);
        }
      }
    }

    ctx.save();
    for (let i = 0; i < fluidFields.length; i += 1) {
      this._drawFluidField(ctx, fluidFields[i]);
    }
    for (let i = 0; i < overlays.length; i += 1) {
      const val = overlays[i];
      switch (val.kind) {
        case 'clothMesh2D':
          this._drawClothMesh(ctx, val);
          break;
        case 'softBody2D':
          this._drawSoftBody(ctx, val);
          break;
        case 'voronoiFracture2D':
          this._drawVoronoiFracture(ctx, val);
          break;
        case 'polygon':
          this._drawPolygon(ctx, val);
          break;
        default:
          break;
      }
    }
    ctx.restore();
  }

  snapshotState() {
    return {
      id: this.id,
      type: this.type,
      name: this.name,
      x: this.x,
      y: this.y,
      rotation: this.rotation,
      scaleX: this.scaleX,
      scaleY: this.scaleY,
      opacity: this.opacity,
      visible: this.visible,
      width: this.width,
      height: this.height,
      seed: this.seed,
      fps: this.fps,
      stroke: this.stroke,
      fill: this.fill,
      accentColor: this.accentColor,
      strokeWidth: this.strokeWidth,
      graphHash: this._graphHash,
      lastFrame: this._lastFrame,
      graph: this.getGraphSpec(),
    };
  }

  captureInitialState() {
    return super.captureInitialState();
  }

  resetToInitialState() {
    super.resetToInitialState();
    this._lastFrame = null;
    this._lastSeed = null;
    this._lastFps = null;
    this._lastEval = null;
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const clone = new ProceduralGraphNode({
      idPrefix: this._idPrefix,
      name: this.name,
      graph: this.getGraphSpec(),
      ...(this._customOperators ? { operators: { ...this._customOperators } } : {}),
      strictOperators: this._strictOperators,
      width: this.width,
      height: this.height,
      seed: this.seed,
      fps: this.fps,
      stroke: this.stroke,
      fill: this.fill,
      accentColor: this.accentColor,
      strokeWidth: this.strokeWidth,
      opacity: this.opacity,
      visible: this.visible,
      x: this.x,
      y: this.y,
      rotation: this.rotation,
      scaleX: this.scaleX,
      scaleY: this.scaleY,
      zIndex: this.zIndex,
      parallax: this.parallax,
      ...(this.meta ? { meta: cloneJsonPlain(this.meta) } : {}),
    });
    return this._finalizeCopy(clone, safeOpts);
  }
}

export function createProceduralGraphNode(opts = {}) {
  return new ProceduralGraphNode(opts);
}

export default {
  DEFAULT_GRAPH_OPERATORS,
  PROCEDURAL_GRAPH_NODE_RESERVED_PREFIX,
  createDefaultProceduralGraphOperators,
  ProceduralGraphNode,
  createProceduralGraphNode,
};

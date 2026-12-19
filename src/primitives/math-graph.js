/**
 * MathGraph & DiGraph Primitives with Deterministic Layouts, Graph Algorithms & Live MatrixNode Sync (ADR-034 / W8-M4)
 * - Undirected `MathGraph extends Node` & Directed `DiGraph extends MathGraph`
 *   (with crisp arrowheads + curved quadratic offsets on bidirectional `(u, v)` + `(v, u)` pairs)
 * - 6 deterministic layouts: `'spring'` (seeded Mulberry32 Fruchterman-Reingold),
 *   `'circular'`, `'tree'`, `'bipartite'`, `'grid'`, `'custom'`
 * - 6 pure deterministic algorithms returning `{ ..., steps }`:
 *   `runBfs`, `runDfs`, `runDijkstra` (throws on negative weights), `runMst` (Kruskal),
 *   `runTopoSort` (Kahn lexicographic, throws on cycle), `runGreedyColoring`
 * - Seek-invariant animations: `animateTraversal`, `animateLayoutMorph`
 * - Live `MatrixNode` sync: `toAdjacencyMatrix()`, `bindAdjacencyMatrix(matrixNode)`
 */

import { Node, deepClone, transformPoint } from '../core/node.js';
import { PALETTE, TYPOGRAPHY } from '../core/palette.js';
import { clamp, lerp, resolveEasing } from '../core/easing.js';
import { createPrng } from '../core/prng.js';
import { resolveFontFamily } from './text-node.js';
import { MatrixNode } from './matrix-node.js';

const VALID_LAYOUTS = new Set(['spring', 'circular', 'tree', 'bipartite', 'grid', 'custom']);
const EPS = 1e-9;
const DEFAULT_COLORING_PALETTE = [
  PALETTE.accentAmber,
  PALETTE.accentSlate,
  PALETTE.inkPure,
  PALETTE.inkMuted,
  PALETTE.ink,
  PALETTE.inkDim,
];

function blendColorTowardBg(color, ratio = 0.16, fallback = '#17171D') {
  if (typeof color !== 'string') return fallback;
  const s = color.trim();
  let r;
  let g;
  let b;
  const hex6 = /^#([0-9a-fA-F]{6})$/.exec(s);
  const hex3 = /^#([0-9a-fA-F]{3})$/.exec(s);
  const rgb = /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)/i.exec(s);
  if (hex6) {
    r = parseInt(hex6[1].slice(0, 2), 16);
    g = parseInt(hex6[1].slice(2, 4), 16);
    b = parseInt(hex6[1].slice(4, 6), 16);
  } else if (hex3) {
    r = parseInt(hex3[1][0] + hex3[1][0], 16);
    g = parseInt(hex3[1][1] + hex3[1][1], 16);
    b = parseInt(hex3[1][2] + hex3[1][2], 16);
  } else if (rgb) {
    r = clamp(Number(rgb[1]), 0, 255);
    g = clamp(Number(rgb[2]), 0, 255);
    b = clamp(Number(rgb[3]), 0, 255);
  } else {
    return fallback;
  }
  const t = clamp(ratio, 0, 1);
  // Obsidian PALETTE.bg = #060608 (6, 6, 8)
  const br = Math.round(6 + (r - 6) * t);
  const bg = Math.round(6 + (g - 6) * t);
  const bb = Math.round(8 + (b - 8) * t);
  const toHex = (n) => clamp(n, 0, 255).toString(16).padStart(2, '0');
  return `#${toHex(br)}${toHex(bg)}${toHex(bb)}`;
}

function normalizePositionLookup(rawMapOrObj, label) {
  const map = new Map();
  if (rawMapOrObj instanceof Map) {
    for (const [k, v] of rawMapOrObj.entries()) {
      map.set(normId(k, label), v);
    }
  } else if (rawMapOrObj && typeof rawMapOrObj === 'object') {
    for (const [k, v] of Object.entries(rawMapOrObj)) {
      map.set(normId(k, label), v);
    }
  }
  return map;
}

function clonePositionsMap(pos, vertices) {
  const out = {};
  for (const v of vertices) {
    const p = pos[v];
    out[v] = { x: p.x, y: p.y };
  }
  return out;
}

function positionsEqual(posA, posB, vertices) {
  if (!posA || !posB) return false;
  for (const v of vertices) {
    const a = posA[v];
    const b = posB[v];
    if (!a || !b) return false;
    if (Math.abs(a.x - b.x) > 1e-12 || Math.abs(a.y - b.y) > 1e-12) return false;
  }
  return true;
}

function normZero(v) {
  return Object.is(v, -0) || v === 0 ? 0 : v;
}

function normId(id, label = 'vertex') {
  if (id === null || id === undefined || (typeof id !== 'string' && typeof id !== 'number')) {
    throw new TypeError(`${label} ID must be a string or number, got ${id === null ? 'null' : typeof id}`);
  }
  const str = String(id).normalize('NFC');
  if (str.length === 0) {
    throw new RangeError(`${label} ID must be non-empty`);
  }
  return str;
}

function parsePos(pos, label = 'position') {
  let x;
  let y;
  if (Array.isArray(pos) && pos.length >= 2) {
    x = pos[0];
    y = pos[1];
  } else if (pos && typeof pos === 'object') {
    x = pos.x;
    y = pos.y;
  } else {
    throw new TypeError(`${label} must be [x, y] or { x, y }`);
  }
  if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
    throw new RangeError(`${label} coordinates must be finite numbers, got (${x}, ${y})`);
  }
  return { x: normZero(x), y: normZero(y) };
}

function edgeKeyFor(u, v, directed) {
  if (directed) return `${u}->${v}`;
  return u <= v ? `${u}--${v}` : `${v}--${u}`;
}

function normalizeEdgeSpec(raw, idx, vertexSet) {
  let from;
  let to;
  let weight = 1;
  let label = null;
  let color = null;

  if (Array.isArray(raw)) {
    if (raw.length < 2) {
      throw new RangeError(`MathGraph edge[${idx}] array must have at least [u, v]`);
    }
    from = normId(raw[0], `edge[${idx}][0]`);
    to = normId(raw[1], `edge[${idx}][1]`);
    if (raw.length >= 3 && raw[2] !== undefined && raw[2] !== null) {
      weight = raw[2];
    }
  } else if (raw && typeof raw === 'object') {
    from = normId(raw.from ?? raw.u ?? raw.source, `edge[${idx}].from`);
    to = normId(raw.to ?? raw.v ?? raw.target, `edge[${idx}].to`);
    if (raw.weight !== undefined && raw.weight !== null) weight = raw.weight;
    if (raw.label !== undefined && raw.label !== null) label = String(raw.label).normalize('NFC');
    if (raw.color !== undefined && raw.color !== null) color = String(raw.color);
  } else {
    throw new TypeError(`MathGraph edge[${idx}] must be [u, v, weight?] or { from, to, weight? }`);
  }

  if (!vertexSet.has(from)) {
    throw new RangeError(`MathGraph edge[${idx}] references unknown vertex "${from}"`);
  }
  if (!vertexSet.has(to)) {
    throw new RangeError(`MathGraph edge[${idx}] references unknown vertex "${to}"`);
  }
  if (typeof weight !== 'number' || !Number.isFinite(weight)) {
    throw new RangeError(`MathGraph edge[${idx}] weight must be a finite number, got ${weight}`);
  }

  return { from, to, weight: normZero(weight), label, color };
}

function formatWeight(w) {
  if (Math.abs(w - Math.round(w)) < 1e-9) return String(Math.round(w));
  return String(Number(w.toFixed(2)));
}

function normalizePositionsIntoBox(rawPos, vertices, width, height, pad) {
  const out = {};
  if (vertices.length === 0) return out;
  if (vertices.length === 1) {
    out[vertices[0]] = { x: 0, y: 0 };
    return out;
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const id of vertices) {
    const p = rawPos[id];
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }

  const availW = Math.max(40, width - pad * 2);
  const availH = Math.max(40, height - pad * 2);
  const spanX = Math.max(1e-6, maxX - minX);
  const spanY = Math.max(1e-6, maxY - minY);
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;

  for (const id of vertices) {
    const p = rawPos[id];
    const nx = spanX > 1e-5 ? ((p.x - cx) / spanX) * availW : 0;
    const ny = spanY > 1e-5 ? ((p.y - cy) / spanY) * availH : 0;
    out[id] = { x: normZero(nx), y: normZero(ny) };
  }
  return out;
}

export class MathGraph extends Node {
  constructor(opts = {}) {
    if (opts !== null && opts !== undefined && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('MathGraph options must be a plain object');
    }
    const safeOpts = opts ?? {};

    if (!Array.isArray(safeOpts.vertices)) {
      throw new TypeError('MathGraph requires a vertices array');
    }
    if (safeOpts.vertices.length === 0) {
      throw new RangeError('MathGraph requires at least 1 vertex');
    }

    const vertices = [];
    const vertexSet = new Set();
    const vertexIndex = new Map();
    for (let i = 0; i < safeOpts.vertices.length; i++) {
      const id = normId(safeOpts.vertices[i], `vertices[${i}]`);
      if (vertexSet.has(id)) {
        throw new RangeError(`MathGraph duplicate vertex ID "${id}"`);
      }
      vertexSet.add(id);
      vertexIndex.set(id, vertices.length);
      vertices.push(id);
    }

    const rawEdges = safeOpts.edges ?? [];
    if (!Array.isArray(rawEdges)) {
      throw new TypeError('MathGraph edges must be an array');
    }
    const directed = Boolean(safeOpts.directed ?? false);
    const edges = [];
    const seenKeys = new Set();
    for (let i = 0; i < rawEdges.length; i++) {
      const e = normalizeEdgeSpec(rawEdges[i], i, vertexSet);
      const key = edgeKeyFor(e.from, e.to, directed);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      edges.push({ ...e, key });
    }

    const layout = safeOpts.layout ?? 'spring';
    if (!VALID_LAYOUTS.has(layout)) {
      throw new RangeError(`MathGraph unknown layout "${layout}". Expected one of: ${[...VALID_LAYOUTS].join(', ')}`);
    }

    const seed = safeOpts.seed ?? 42;
    if (typeof seed !== 'number' || !Number.isFinite(seed)) {
      throw new RangeError(`MathGraph seed must be a finite number, got ${seed}`);
    }

    const width = safeOpts.width ?? 560;
    const height = safeOpts.height ?? 400;
    if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0 || typeof height !== 'number' || !Number.isFinite(height) || height <= 0) {
      throw new RangeError(`MathGraph dimensions must be positive finite, got ${width}x${height}`);
    }

    const vertexRadius = safeOpts.vertexRadius ?? 22;
    if (typeof vertexRadius !== 'number' || !Number.isFinite(vertexRadius) || vertexRadius <= 0) {
      throw new RangeError(`MathGraph vertexRadius must be positive finite, got ${vertexRadius}`);
    }

    const fontSize = safeOpts.fontSize ?? 16;
    if (typeof fontSize !== 'number' || !Number.isFinite(fontSize) || fontSize <= 0) {
      throw new RangeError(`MathGraph fontSize must be positive finite, got ${fontSize}`);
    }

    const edgeWidth = safeOpts.edgeWidth ?? 2;
    if (typeof edgeWidth !== 'number' || !Number.isFinite(edgeWidth) || edgeWidth <= 0) {
      throw new RangeError(`MathGraph edgeWidth must be positive finite, got ${edgeWidth}`);
    }

    const root = safeOpts.root !== undefined && safeOpts.root !== null
      ? normId(safeOpts.root, 'root')
      : vertices[0];
    if (!vertexSet.has(root)) {
      throw new RangeError(`MathGraph root "${root}" does not exist in vertices`);
    }

    super({ idPrefix: directed ? 'digraph' : 'math_graph', ...safeOpts });

    this.directed = directed;
    this.vertices = vertices;
    this.edges = edges;
    this.layout = layout;
    this.seed = seed;
    this.width = width;
    this.height = height;
    this.root = root;
    this.partitions = safeOpts.partitions ?? null;

    this.vertexRadius = vertexRadius;
    this.vertexFill = safeOpts.vertexFill ?? '#17171D';
    this.vertexStroke = safeOpts.vertexStroke ?? PALETTE.inkMuted;
    this.vertexStrokeWidth = safeOpts.vertexStrokeWidth ?? 2;
    this.edgeColor = safeOpts.edgeColor ?? PALETTE.inkMuted;
    this.edgeWidth = edgeWidth;
    this.activeColor = safeOpts.activeColor ?? PALETTE.accentAmber;
    this.visitedColor = safeOpts.visitedColor ?? PALETTE.accentSlate;
    this.labelColor = safeOpts.labelColor ?? PALETTE.inkPure;
    this.weightColor = safeOpts.weightColor ?? PALETTE.ink;
    this.fontSize = fontSize;
    this.fontFamily = resolveFontFamily(safeOpts.fontFamily, TYPOGRAPHY.mono);
    this.showLabels = Boolean(safeOpts.showLabels ?? true);
    this.showWeights = Boolean(safeOpts.showWeights ?? false);
    this.arrowSize = safeOpts.arrowSize ?? 11;
    this.curveOffset = safeOpts.curveOffset ?? 22;

    this._vertexSet = vertexSet;
    this._vertexIndex = vertexIndex;
    this._bidirectionalKeys = new Set();
    if (this.directed) {
      const pairSet = new Set(this.edges.map((e) => `${e.from}->${e.to}`));
      for (const e of this.edges) {
        if (e.from !== e.to && pairSet.has(`${e.to}->${e.from}`)) {
          this._bidirectionalKeys.add(e.key);
        }
      }
    }

    // Animatable state (plain objects/arrays -> automatically snapshotted by Node.captureInitialState)
    this.positions = this.computeLayout(layout, {
      vertexPositions: safeOpts.vertexPositions,
      root: this.root,
      partitions: this.partitions,
      seed: this.seed,
    });
    this.vertexStates = {};
    this.vertexColors = {};
    for (const v of this.vertices) {
      this.vertexStates[v] = 'idle';
      this.vertexColors[v] = null;
    }
    this.edgeStates = {};
    for (const e of this.edges) {
      this.edgeStates[e.key] = 'idle';
    }
    this.activeEdges = [];
    this.highlightedEdges = [];
    this.progress = 0;

    // Tracks chained animateLayoutMorph() endpoints without mutating this.positions until evaluation
    this._scheduledPositions = null;
    this._scheduledBasePositions = null;
  }

  _buildAdjacency(ignoreDirection = false) {
    const adj = new Map();
    for (const v of this.vertices) adj.set(v, []);
    for (const e of this.edges) {
      adj.get(e.from).push({ to: e.to, weight: e.weight, edge: e });
      if (!this.directed || ignoreDirection) {
        if (e.from !== e.to) {
          adj.get(e.to).push({ to: e.from, weight: e.weight, edge: e });
        }
      }
    }
    // Sort neighbor lists deterministically by vertex declaration index
    for (const list of adj.values()) {
      list.sort((a, b) => (this._vertexIndex.get(a.to) - this._vertexIndex.get(b.to)) || (a.weight - b.weight));
    }
    return adj;
  }

  computeLayout(layoutName, opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    if (!VALID_LAYOUTS.has(layoutName)) {
      throw new RangeError(`MathGraph.computeLayout unknown layout "${layoutName}"`);
    }
    const n = this.vertices.length;
    const pad = this.vertexRadius + 24;

    if (layoutName === 'custom') {
      const vp = safeOpts.vertexPositions;
      if (!vp || (typeof vp !== 'object' && !(vp instanceof Map))) {
        throw new TypeError('MathGraph custom layout requires vertexPositions object or Map');
      }
      const vpMap = normalizePositionLookup(vp, 'vertexPositions');
      const out = {};
      for (const id of this.vertices) {
        const raw = vpMap.get(id);
        if (raw === undefined) {
          throw new RangeError(`MathGraph custom layout missing position for vertex "${id}"`);
        }
        out[id] = parsePos(raw, `vertexPositions["${id}"]`);
      }
      return out;
    }

    if (layoutName === 'circular') {
      const out = {};
      if (n === 1) {
        out[this.vertices[0]] = { x: 0, y: 0 };
        return out;
      }
      const rx = Math.max(40, this.width * 0.5 - pad);
      const ry = Math.max(40, this.height * 0.5 - pad);
      for (let i = 0; i < n; i++) {
        const a = -Math.PI / 2 + (Math.PI * 2 * i) / n;
        out[this.vertices[i]] = {
          x: normZero(Math.cos(a) * rx),
          y: normZero(Math.sin(a) * ry),
        };
      }
      return out;
    }

    if (layoutName === 'grid') {
      const out = {};
      const cols = Math.ceil(Math.sqrt(n));
      const rows = Math.ceil(n / cols);
      const availW = Math.max(40, this.width - pad * 2);
      const availH = Math.max(40, this.height - pad * 2);
      for (let i = 0; i < n; i++) {
        const r = Math.floor(i / cols);
        const c = i % cols;
        const x = cols === 1 ? 0 : (-availW * 0.5 + (c / (cols - 1)) * availW);
        const y = rows === 1 ? 0 : (-availH * 0.5 + (r / (rows - 1)) * availH);
        out[this.vertices[i]] = { x: normZero(x), y: normZero(y) };
      }
      return out;
    }

    if (layoutName === 'tree') {
      const adj = this._buildAdjacency(true);
      const startRoot = safeOpts.root !== undefined && safeOpts.root !== null
        ? normId(safeOpts.root, 'root')
        : this.root;
      if (!this._vertexSet.has(startRoot)) {
        throw new RangeError(`MathGraph tree layout unknown root "${startRoot}"`);
      }

      const depth = new Map();
      const order = [];
      const visitComponent = (seedNode) => {
        const queue = [seedNode];
        depth.set(seedNode, 0);
        let head = 0;
        while (head < queue.length) {
          const u = queue[head++];
          order.push(u);
          const d = depth.get(u);
          for (const nb of adj.get(u)) {
            if (!depth.has(nb.to)) {
              depth.set(nb.to, d + 1);
              queue.push(nb.to);
            }
          }
        }
      };

      visitComponent(startRoot);
      for (const v of this.vertices) {
        if (!depth.has(v)) visitComponent(v);
      }

      const layers = new Map();
      let maxD = 0;
      for (const v of order) {
        const d = depth.get(v);
        if (d > maxD) maxD = d;
        if (!layers.has(d)) layers.set(d, []);
        layers.get(d).push(v);
      }

      const availW = Math.max(40, this.width - pad * 2);
      const availH = Math.max(40, this.height - pad * 2);
      const out = {};
      for (let d = 0; d <= maxD; d++) {
        const row = layers.get(d) || [];
        const y = maxD === 0 ? 0 : (-availH * 0.5 + (d / maxD) * availH);
        for (let i = 0; i < row.length; i++) {
          const x = row.length === 1 ? 0 : (-availW * 0.5 + (i / (row.length - 1)) * availW);
          out[row[i]] = { x: normZero(x), y: normZero(y) };
        }
      }
      return out;
    }

    if (layoutName === 'bipartite') {
      let leftSet = [];
      let rightSet = [];
      const partitions = safeOpts.partitions ?? this.partitions;

      let hasOddCycle = false;
      if (Array.isArray(partitions) && partitions.length === 2) {
        const seen = new Set();
        for (const rawId of partitions[0]) {
          const id = normId(rawId, 'partitions[0]');
          if (!this._vertexSet.has(id)) throw new RangeError(`MathGraph bipartite partition references unknown vertex "${id}"`);
          if (!seen.has(id)) { seen.add(id); leftSet.push(id); }
        }
        for (const rawId of partitions[1]) {
          const id = normId(rawId, 'partitions[1]');
          if (!this._vertexSet.has(id)) throw new RangeError(`MathGraph bipartite partition references unknown vertex "${id}"`);
          if (!seen.has(id)) { seen.add(id); rightSet.push(id); }
        }
        for (const v of this.vertices) {
          if (!seen.has(v)) rightSet.push(v);
        }
      } else {
        const adj = this._buildAdjacency(true);
        const side = new Map();
        for (const start of this.vertices) {
          if (side.has(start)) continue;
          side.set(start, 0);
          const q = [start];
          let h = 0;
          while (h < q.length) {
            const u = q[h++];
            const s = side.get(u);
            for (const nb of adj.get(u)) {
              if (!side.has(nb.to)) {
                side.set(nb.to, 1 - s);
                q.push(nb.to);
              } else if (nb.to !== u && side.get(nb.to) === s) {
                hasOddCycle = true;
              }
            }
          }
        }
        for (const v of this.vertices) {
          if (side.get(v) === 0) leftSet.push(v);
          else rightSet.push(v);
        }
        if (hasOddCycle && (leftSet.length === 0 || rightSet.length === 0) && this.vertices.length >= 2) {
          leftSet = this.vertices.filter((_, idx) => idx % 2 === 0);
          rightSet = this.vertices.filter((_, idx) => idx % 2 === 1);
        }
      }

      const availW = Math.max(80, this.width - pad * 2);
      const availH = Math.max(40, this.height - pad * 2);
      const out = {};
      const placeCol = (list, xVal, bowSign) => {
        const listSet = new Set(list);
        const hasInternalEdge = hasOddCycle && list.length >= 3 && this.edges.some(
          (e) => e.from !== e.to && listSet.has(e.from) && listSet.has(e.to),
        );
        const bowMax = hasInternalEdge ? Math.min(36, availW * 0.1) : 0;
        for (let i = 0; i < list.length; i++) {
          const frac = list.length === 1 ? 0.5 : i / (list.length - 1);
          const y = list.length === 1 ? 0 : (-availH * 0.5 + frac * availH);
          const bow = bowMax > 0 ? bowSign * Math.sin(Math.PI * frac) * bowMax : 0;
          out[list[i]] = { x: normZero(xVal + bow), y: normZero(y) };
        }
      };
      if (leftSet.length === 1 && rightSet.length === 0) {
        out[leftSet[0]] = { x: 0, y: 0 };
      } else if (rightSet.length === 1 && leftSet.length === 0) {
        out[rightSet[0]] = { x: 0, y: 0 };
      } else {
        placeCol(leftSet, -availW * 0.36, -1);
        placeCol(rightSet, availW * 0.36, 1);
      }
      return out;
    }

    // Default: Seeded Fruchterman-Reingold spring layout (Mulberry32, ZERO Math.random)
    const rng = createPrng(safeOpts.seed ?? this.seed);
    const availW = Math.max(80, this.width - pad * 2);
    const availH = Math.max(80, this.height - pad * 2);
    const area = availW * availH;
    const k = Math.sqrt(area / Math.max(1, n));

    const pos = {};
    for (let i = 0; i < n; i++) {
      // Seeded jitter around a gentle ring for fast convergence & non-overlap
      const a = (Math.PI * 2 * i) / n + rng.float(-0.25, 0.25);
      const rScale = 0.32 + rng.float(0, 0.14);
      pos[this.vertices[i]] = {
        x: Math.cos(a) * availW * rScale,
        y: Math.sin(a) * availH * rScale,
      };
    }

    const disp = {};
    const iterations = 120;
    let temp = Math.min(availW, availH) * 0.18;
    const cooling = temp / (iterations + 1);

    for (let iter = 0; iter < iterations; iter++) {
      for (const v of this.vertices) {
        disp[v] = { x: 0, y: 0 };
      }
      // Repulsive forces between all pairs
      for (let i = 0; i < n; i++) {
        const u = this.vertices[i];
        for (let j = i + 1; j < n; j++) {
          const v = this.vertices[j];
          let dx = pos[u].x - pos[v].x;
          let dy = pos[u].y - pos[v].y;
          let dist = Math.hypot(dx, dy);
          if (dist < 1e-4) {
            dx = rng.float(-1, 1) || 0.5;
            dy = rng.float(-1, 1) || -0.5;
            dist = Math.hypot(dx, dy);
          }
          const force = (k * k) / dist;
          const fx = (dx / dist) * force;
          const fy = (dy / dist) * force;
          disp[u].x += fx;
          disp[u].y += fy;
          disp[v].x -= fx;
          disp[v].y -= fy;
        }
      }
      // Attractive forces along edges
      for (const e of this.edges) {
        if (e.from === e.to) continue;
        const dx = pos[e.from].x - pos[e.to].x;
        const dy = pos[e.from].y - pos[e.to].y;
        const dist = Math.max(1e-4, Math.hypot(dx, dy));
        const force = (dist * dist) / k;
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        disp[e.from].x -= fx;
        disp[e.from].y -= fy;
        disp[e.to].x += fx;
        disp[e.to].y += fy;
      }
      // Gentle center gravity so disconnected graphs stay tightly framed
      for (const v of this.vertices) {
        disp[v].x -= pos[v].x * 0.05;
        disp[v].y -= pos[v].y * 0.05;
      }
      // Apply bounded displacement
      for (const v of this.vertices) {
        const d = Math.hypot(disp[v].x, disp[v].y);
        if (d > 1e-6) {
          const step = Math.min(d, temp);
          pos[v].x += (disp[v].x / d) * step;
          pos[v].y += (disp[v].y / d) * step;
        }
      }
      temp = Math.max(0.5, temp - cooling);
    }

    const normalized = normalizePositionsIntoBox(pos, this.vertices, this.width, this.height, pad);

    // Minimum vertex separation nudge pass so circles never overlap
    const minSep = this.vertexRadius * 2.6;
    for (let pass = 0; pass < 12; pass++) {
      let moved = false;
      for (let i = 0; i < n; i++) {
        const u = this.vertices[i];
        for (let j = i + 1; j < n; j++) {
          const v = this.vertices[j];
          const dx = normalized[v].x - normalized[u].x;
          const dy = normalized[v].y - normalized[u].y;
          const dist = Math.hypot(dx, dy);
          if (dist < minSep) {
            const ux = dist > 1e-6 ? dx / dist : 1;
            const uy = dist > 1e-6 ? dy / dist : 0;
            const push = (minSep - dist) * 0.52;
            normalized[u].x -= ux * push;
            normalized[u].y -= uy * push;
            normalized[v].x += ux * push;
            normalized[v].y += uy * push;
            moved = true;
          }
        }
      }
      if (!moved) break;
    }

    return normalizePositionsIntoBox(normalized, this.vertices, this.width, this.height, pad);
  }

  getVertexPosition(id) {
    const key = normId(id, 'vertex');
    if (!this._vertexSet.has(key)) {
      throw new RangeError(`MathGraph.getVertexPosition unknown vertex "${key}"`);
    }
    const p = this.positions[key];
    return { x: normZero(p.x), y: normZero(p.y) };
  }

  getVertexWorldPosition(id) {
    const local = this.getVertexPosition(id);
    return transformPoint(this.getWorldMatrix(), local.x, local.y);
  }

  // ============================================================================
  // Pure Deterministic Graph Algorithms
  // ============================================================================

  runBfs(start) {
    const s = normId(start, 'runBfs(start)');
    if (!this._vertexSet.has(s)) {
      throw new RangeError(`MathGraph.runBfs unknown start vertex "${s}"`);
    }
    const adj = this._buildAdjacency(false);
    const visited = new Set([s]);
    const order = [];
    const parent = { [s]: null };
    const distances = { [s]: 0 };
    const visitedEdges = [];
    const steps = [];
    const queue = [s];

    steps.push({
      type: 'visit',
      vertex: s,
      activeVertices: [s],
      visitedVertices: [s],
      activeEdges: [],
      visitedEdges: [],
    });

    let head = 0;
    while (head < queue.length) {
      const u = queue[head++];
      order.push(u);
      for (const nb of adj.get(u)) {
        const v = nb.to;
        if (!visited.has(v)) {
          visited.add(v);
          parent[v] = u;
          distances[v] = distances[u] + 1;
          visitedEdges.push([u, v]);
          queue.push(v);
          steps.push({
            type: 'edge',
            from: u,
            to: v,
            vertex: v,
            activeVertices: [v],
            visitedVertices: [...visited],
            activeEdges: [[u, v]],
            visitedEdges: visitedEdges.map((pair) => [...pair]),
          });
        }
      }
    }

    return { order, parent, distances, visitedEdges, steps };
  }

  runDfs(start) {
    const s = normId(start, 'runDfs(start)');
    if (!this._vertexSet.has(s)) {
      throw new RangeError(`MathGraph.runDfs unknown start vertex "${s}"`);
    }
    const adj = this._buildAdjacency(false);
    const visited = new Set();
    const order = [];
    const parent = { [s]: null };
    const discovery = {};
    const finish = {};
    const visitedEdges = [];
    const steps = [];
    let time = 0;

    const dfsVisit = (u, incomingEdge) => {
      visited.add(u);
      order.push(u);
      discovery[u] = ++time;
      if (incomingEdge) {
        visitedEdges.push(incomingEdge);
      }
      steps.push({
        type: incomingEdge ? 'edge' : 'visit',
        vertex: u,
        ...(incomingEdge ? { from: incomingEdge[0], to: incomingEdge[1] } : {}),
        activeVertices: [u],
        visitedVertices: [...visited],
        activeEdges: incomingEdge ? [[...incomingEdge]] : [],
        visitedEdges: visitedEdges.map((pair) => [...pair]),
      });

      for (const nb of adj.get(u)) {
        if (!visited.has(nb.to)) {
          parent[nb.to] = u;
          dfsVisit(nb.to, [u, nb.to]);
        }
      }
      finish[u] = ++time;
    };

    dfsVisit(s, null);
    return { order, parent, discovery, finish, visitedEdges, steps };
  }

  runDijkstra(start, target = null) {
    const s = normId(start, 'runDijkstra(start)');
    if (!this._vertexSet.has(s)) {
      throw new RangeError(`MathGraph.runDijkstra unknown start vertex "${s}"`);
    }
    let t = null;
    if (target !== undefined && target !== null) {
      t = normId(target, 'runDijkstra(target)');
      if (!this._vertexSet.has(t)) {
        throw new RangeError(`MathGraph.runDijkstra unknown target vertex "${t}"`);
      }
    }
    for (const e of this.edges) {
      if (e.weight < 0) {
        throw new RangeError(`MathGraph.runDijkstra does not support negative edge weight (${e.from} -> ${e.to}: ${e.weight})`);
      }
    }

    const adj = this._buildAdjacency(false);
    const distances = {};
    const parent = {};
    for (const v of this.vertices) {
      distances[v] = Infinity;
      parent[v] = null;
    }
    distances[s] = 0;

    const settled = new Set();
    const visitedEdges = [];
    const steps = [];

    while (settled.size < this.vertices.length) {
      let u = null;
      let bestDist = Infinity;
      for (const v of this.vertices) {
        if (settled.has(v)) continue;
        if (distances[v] < bestDist - 1e-12) {
          bestDist = distances[v];
          u = v;
        }
      }
      if (u === null || !Number.isFinite(bestDist)) break;

      settled.add(u);
      const treeEdge = parent[u] !== null ? [parent[u], u] : null;
      if (treeEdge) visitedEdges.push(treeEdge);
      steps.push({
        type: 'settle',
        vertex: u,
        distance: distances[u],
        activeVertices: [u],
        visitedVertices: [...settled],
        activeEdges: treeEdge ? [[...treeEdge]] : [],
        visitedEdges: visitedEdges.map((pair) => [...pair]),
      });

      if (t !== null && u === t) break;

      for (const nb of adj.get(u)) {
        if (settled.has(nb.to)) continue;
        const alt = distances[u] + nb.weight;
        if (alt < distances[nb.to] - 1e-12) {
          distances[nb.to] = normZero(alt);
          parent[nb.to] = u;
          steps.push({
            type: 'relax',
            from: u,
            to: nb.to,
            vertex: nb.to,
            distance: distances[nb.to],
            activeVertices: [u, nb.to],
            visitedVertices: [...settled],
            activeEdges: [[u, nb.to]],
            visitedEdges: visitedEdges.map((pair) => [...pair]),
          });
        }
      }
    }

    const path = [];
    if (t !== null && Number.isFinite(distances[t])) {
      let curr = t;
      while (curr !== null) {
        path.push(curr);
        curr = parent[curr];
      }
      path.reverse();
    }

    return { distances, parent, path, steps };
  }

  runMst() {
    if (this.directed) {
      throw new RangeError('MathGraph.runMst requires an undirected MathGraph');
    }
    const parent = new Map();
    const rank = new Map();
    for (const v of this.vertices) {
      parent.set(v, v);
      rank.set(v, 0);
    }
    const find = (x) => {
      let r = x;
      while (parent.get(r) !== r) r = parent.get(r);
      let c = x;
      while (parent.get(c) !== r) {
        const nxt = parent.get(c);
        parent.set(c, r);
        c = nxt;
      }
      return r;
    };
    const unite = (a, b) => {
      const ra = find(a);
      const rb = find(b);
      if (ra === rb) return false;
      const rka = rank.get(ra);
      const rkb = rank.get(rb);
      if (rka < rkb) parent.set(ra, rb);
      else if (rka > rkb) parent.set(rb, ra);
      else {
        parent.set(rb, ra);
        rank.set(ra, rka + 1);
      }
      return true;
    };

    const sortedEdges = this.edges
      .filter((e) => e.from !== e.to)
      .slice()
      .sort((a, b) => (
        (a.weight - b.weight)
        || (this._vertexIndex.get(a.from) - this._vertexIndex.get(b.from))
        || (this._vertexIndex.get(a.to) - this._vertexIndex.get(b.to))
      ));

    const mstEdges = [];
    const visitedVerts = new Set();
    const steps = [];
    let totalWeight = 0;

    for (const e of sortedEdges) {
      const accepted = unite(e.from, e.to);
      if (accepted) {
        mstEdges.push({ from: e.from, to: e.to, weight: e.weight });
        totalWeight += e.weight;
        visitedVerts.add(e.from);
        visitedVerts.add(e.to);
      }
      steps.push({
        type: accepted ? 'accept' : 'reject',
        from: e.from,
        to: e.to,
        weight: e.weight,
        accepted,
        activeVertices: [e.from, e.to],
        visitedVertices: [...visitedVerts],
        activeEdges: [[e.from, e.to]],
        visitedEdges: mstEdges.map((me) => [me.from, me.to]),
      });
    }

    return { edges: mstEdges, totalWeight: normZero(totalWeight), steps };
  }

  runTopoSort() {
    if (!this.directed) {
      throw new RangeError('MathGraph.runTopoSort requires a directed DiGraph');
    }
    const inDeg = new Map();
    const adj = this._buildAdjacency(false);
    for (const v of this.vertices) inDeg.set(v, 0);
    for (const e of this.edges) {
      inDeg.set(e.to, inDeg.get(e.to) + 1);
    }

    // Deterministic lexicographic tie-breaking among zero-indegree ready vertices
    const ready = this.vertices.filter((v) => inDeg.get(v) === 0).sort();
    const order = [];
    const visitedEdges = [];
    const steps = [];

    while (ready.length > 0) {
      const u = ready.shift();
      order.push(u);
      const outEdges = [];
      for (const nb of adj.get(u)) {
        const nextDeg = inDeg.get(nb.to) - 1;
        inDeg.set(nb.to, nextDeg);
        outEdges.push([u, nb.to]);
        visitedEdges.push([u, nb.to]);
        if (nextDeg === 0) {
          ready.push(nb.to);
        }
      }
      ready.sort();
      steps.push({
        type: 'emit',
        vertex: u,
        activeVertices: [u],
        visitedVertices: [...order],
        activeEdges: outEdges,
        visitedEdges: visitedEdges.map((pair) => [...pair]),
      });
    }

    if (order.length !== this.vertices.length) {
      throw new RangeError('DiGraph.runTopoSort failed: graph contains a directed cycle');
    }
    return { order, steps };
  }

  runGreedyColoring() {
    for (const e of this.edges) {
      if (e.from === e.to) {
        throw new RangeError(`MathGraph.runGreedyColoring cannot properly color graph with self-loop on vertex "${e.from}"`);
      }
    }
    const adj = this._buildAdjacency(true);
    const colors = {};
    const steps = [];
    let maxColor = -1;

    for (const u of this.vertices) {
      const used = new Set();
      for (const nb of adj.get(u)) {
        if (colors[nb.to] !== undefined) {
          used.add(colors[nb.to]);
        }
      }
      let c = 0;
      while (used.has(c)) c++;
      colors[u] = c;
      if (c > maxColor) maxColor = c;
      steps.push({
        type: 'color',
        vertex: u,
        colorIndex: c,
        activeVertices: [u],
        visitedVertices: Object.keys(colors),
        activeEdges: [],
        visitedEdges: [],
      });
    }

    return {
      colors,
      chromaticBound: maxColor + 1,
      steps,
    };
  }

  // ============================================================================
  // Seek-Invariant Timeline Animations
  // ============================================================================

  animateTraversal(timeline, resultOrSteps, opts = {}) {
    if (!timeline || typeof timeline.action !== 'function') {
      throw new TypeError('MathGraph.animateTraversal requires a valid Timeline instance');
    }
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const steps = Array.isArray(resultOrSteps)
      ? resultOrSteps
      : (Array.isArray(resultOrSteps?.steps) ? resultOrSteps.steps : null);
    if (!steps) {
      throw new TypeError('MathGraph.animateTraversal requires a steps array or algorithm result');
    }
    if (steps.length === 0) {
      return this;
    }

    const start = safeOpts.at ?? timeline.cursor ?? 0;
    const stepDuration = safeOpts.stepDuration ?? 0.35;
    const duration = safeOpts.duration ?? Math.max(0.2, steps.length * stepDuration);
    const finalPath = Array.isArray(resultOrSteps?.path) && resultOrSteps.path.length >= 2 && safeOpts.finalPathHighlight !== false
      ? resultOrSteps.path
      : null;
    const totalStages = finalPath ? steps.length + 1 : steps.length;
    const sfxPreset = safeOpts.sfx !== undefined ? safeOpts.sfx : null;
    const hasColorSteps = steps.some((s) => s && (s.type === 'color' || Number.isInteger(s.colorIndex)));
    const baseVertexColors = hasColorSteps ? { ...this.vertexColors } : null;
    const coloringPalette = Array.isArray(safeOpts.coloringPalette) && safeOpts.coloringPalette.length > 0
      ? safeOpts.coloringPalette
      : DEFAULT_COLORING_PALETTE;

    if (sfxPreset) {
      for (let i = 0; i < totalStages; i++) {
        const tSfx = start + (i / totalStages) * duration;
        timeline.sfx(sfxPreset, tSfx, { volume: safeOpts.sfxVolume ?? 0.35 });
      }
    }

    const applyStage = (p) => {
      const clampedP = clamp(p, 0, 1);
      this.progress = clampedP;
      for (const v of this.vertices) this.vertexStates[v] = 'idle';
      for (const e of this.edges) this.edgeStates[e.key] = 'idle';
      if (hasColorSteps) {
        for (const v of this.vertices) this.vertexColors[v] = baseVertexColors[v] ?? null;
      }
      this.activeEdges = [];
      this.highlightedEdges = [];

      if (clampedP <= 1e-9 && safeOpts.clearBeforeStart === true) {
        return;
      }

      const stageIdx = Math.min(totalStages - 1, Math.floor(clampedP * totalStages));
      if (hasColorSteps) {
        const maxColorStep = Math.min(steps.length - 1, stageIdx);
        for (let i = 0; i <= maxColorStep; i++) {
          const cst = steps[i];
          if (cst && Number.isInteger(cst.colorIndex) && cst.colorIndex >= 0 && this._vertexSet.has(cst.vertex)) {
            this.vertexColors[cst.vertex] = coloringPalette[cst.colorIndex % coloringPalette.length];
          }
        }
      }
      if (finalPath && stageIdx === totalStages - 1) {
        const lastStep = steps[steps.length - 1];
        for (const v of (lastStep.visitedVertices || [])) {
          if (this._vertexSet.has(v)) this.vertexStates[v] = 'visited';
        }
        for (const [u, v] of (lastStep.visitedEdges || [])) {
          const k = edgeKeyFor(u, v, this.directed);
          if (k in this.edgeStates) this.edgeStates[k] = 'visited';
          this.highlightedEdges.push([u, v]);
        }
        for (let i = 0; i < finalPath.length; i++) {
          this.vertexStates[finalPath[i]] = 'active';
          if (i + 1 < finalPath.length) {
            const u = finalPath[i];
            const v = finalPath[i + 1];
            const k = edgeKeyFor(u, v, this.directed);
            if (k in this.edgeStates) this.edgeStates[k] = 'active';
            this.activeEdges.push([u, v]);
          }
        }
        return;
      }

      const st = steps[Math.min(steps.length - 1, stageIdx)];
      for (const v of (st.visitedVertices || [])) {
        if (this._vertexSet.has(v)) this.vertexStates[v] = 'visited';
      }
      for (const v of (st.activeVertices || [])) {
        if (this._vertexSet.has(v)) this.vertexStates[v] = 'active';
      }
      for (const [u, v] of (st.visitedEdges || [])) {
        const k = edgeKeyFor(u, v, this.directed);
        if (k in this.edgeStates) this.edgeStates[k] = 'visited';
        this.highlightedEdges.push([u, v]);
      }
      for (const [u, v] of (st.activeEdges || [])) {
        const k = edgeKeyFor(u, v, this.directed);
        if (k in this.edgeStates) this.edgeStates[k] = 'active';
        this.activeEdges.push([u, v]);
      }
    };

    timeline.action(start, duration, (p) => applyStage(p), {
      target: this,
      ease: 'linear',
      label: safeOpts.label ?? 'graph_traversal',
    });

    return this;
  }

  animateLayoutMorph(timeline, targetLayoutOrPositions, opts = {}) {
    if (!timeline || typeof timeline.action !== 'function') {
      throw new TypeError('MathGraph.animateLayoutMorph requires a valid Timeline instance');
    }
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const targetPositions = typeof targetLayoutOrPositions === 'string'
      ? this.computeLayout(targetLayoutOrPositions, safeOpts)
      : this.computeLayout('custom', { vertexPositions: targetLayoutOrPositions });

    const explicitFromMap = safeOpts.fromPositions
      ? normalizePositionLookup(safeOpts.fromPositions, 'fromPositions')
      : null;
    const canReuseScheduled = this._scheduledPositions !== null
      && positionsEqual(this.positions, this._scheduledBasePositions, this.vertices);
    if (!canReuseScheduled) {
      this._scheduledPositions = null;
      this._scheduledBasePositions = null;
    }

    const fromPositions = {};
    for (const v of this.vertices) {
      const src = (explicitFromMap && explicitFromMap.has(v))
        ? explicitFromMap.get(v)
        : (canReuseScheduled ? this._scheduledPositions[v] : this.positions[v]);
      fromPositions[v] = parsePos(src, `fromPositions["${v}"]`);
    }

    this._scheduledPositions = clonePositionsMap(targetPositions, this.vertices);
    this._scheduledBasePositions = clonePositionsMap(this.positions, this.vertices);

    const start = safeOpts.at ?? timeline.cursor ?? 0;
    const duration = safeOpts.duration ?? 1.0;
    const easeFn = resolveEasing(safeOpts.ease ?? 'power2.inOut');

    timeline.action(
      start,
      duration,
      (rawP) => {
        const e = easeFn(clamp(rawP, 0, 1));
        this.progress = clamp(rawP, 0, 1);
        for (const v of this.vertices) {
          this.positions[v] = {
            x: normZero(lerp(fromPositions[v].x, targetPositions[v].x, e)),
            y: normZero(lerp(fromPositions[v].y, targetPositions[v].y, e)),
          };
        }
      },
      {
        target: this,
        ease: 'linear',
        sfx: safeOpts.sfx,
        label: safeOpts.label ?? 'graph_layout_morph',
      },
    );

    return this;
  }

  // ============================================================================
  // Live MatrixNode Adjacency Sync
  // ============================================================================

  toAdjacencyMatrix(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const weighted = Boolean(safeOpts.weighted ?? this.showWeights);
    const n = this.vertices.length;
    const rows = Array.from({ length: n }, () => new Array(n).fill(0));

    for (const e of this.edges) {
      const r = this._vertexIndex.get(e.from);
      const c = this._vertexIndex.get(e.to);
      const val = weighted ? e.weight : 1;
      rows[r][c] = val;
      if (!this.directed) {
        rows[c][r] = val;
      }
    }

    return new MatrixNode({
      ...safeOpts,
      rows,
      rowLabels: [...this.vertices],
      colLabels: [...this.vertices],
    });
  }

  bindAdjacencyMatrix(matrixNode, opts = {}) {
    if (!(matrixNode instanceof MatrixNode)) {
      throw new TypeError('MathGraph.bindAdjacencyMatrix requires a MatrixNode instance');
    }
    const n = this.vertices.length;
    if (matrixNode.rowCount !== n || matrixNode.colCount !== n) {
      throw new RangeError(
        `MathGraph.bindAdjacencyMatrix size mismatch: graph has ${n} vertices, MatrixNode is ${matrixNode.rowCount}x${matrixNode.colCount}`,
      );
    }
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const activeColor = safeOpts.activeColor ?? this.activeColor;
    const visitedColor = safeOpts.visitedColor ?? this.visitedColor;
    const updaterId = safeOpts.id ?? `graph_adj_sync_${this.id}_${matrixNode._updaterLocalSeq ?? 0}`;

    const syncFn = () => {
      const map = new Map();
      const putCell = (u, v, color) => {
        const r = this._vertexIndex.get(u);
        const c = this._vertexIndex.get(v);
        if (r === undefined || c === undefined) return;
        map.set(`${r},${c}`, { row: r, col: c, color });
        if (!this.directed) {
          map.set(`${c},${r}`, { row: c, col: r, color });
        }
      };

      for (const pair of (this.highlightedEdges || [])) {
        if (Array.isArray(pair) && pair.length >= 2) {
          putCell(pair[0], pair[1], visitedColor);
        }
      }
      for (const e of this.edges) {
        if (this.edgeStates[e.key] === 'visited') {
          putCell(e.from, e.to, visitedColor);
        }
      }
      for (const pair of (this.activeEdges || [])) {
        if (Array.isArray(pair) && pair.length >= 2) {
          putCell(pair[0], pair[1], activeColor);
        }
      }
      for (const e of this.edges) {
        if (this.edgeStates[e.key] === 'active') {
          putCell(e.from, e.to, activeColor);
        }
      }

      matrixNode.cellHighlights = [...map.values()];
    };

    matrixNode.addUpdater(syncFn, { id: updaterId, priority: safeOpts.priority ?? 40 });
    syncFn();

    return {
      sync: syncFn,
      dispose() {
        matrixNode.removeUpdater(updaterId);
      },
    };
  }

  // ============================================================================
  // Bounds & Canvas2D Rendering
  // ============================================================================

  _edgeGeometry(e) {
    const p1 = this.positions[e.from];
    const p2 = this.positions[e.to];
    if (e.from === e.to) {
      const loopR = this.vertexRadius * 1.15;
      const cx = p1.x;
      const cy = p1.y - this.vertexRadius - loopR * 0.6;
      const dCenters = this.vertexRadius + loopR * 0.6;
      const targetR = this.vertexRadius + 2;
      const sinAlpha = clamp(
        (loopR * loopR + dCenters * dCenters - targetR * targetR) / (2 * dCenters * loopR),
        -0.95,
        0.95,
      );
      const alpha = Math.asin(sinAlpha);
      const ex = cx + Math.cos(alpha) * loopR;
      const ey = cy + Math.sin(alpha) * loopR;
      // Clockwise tangent along loop circle at `alpha` pointing into vertex rim
      const tx = -Math.sin(alpha);
      const ty = Math.cos(alpha);
      return {
        isLoop: true,
        cx,
        cy,
        loopR,
        ex,
        ey,
        tx,
        ty,
        labelPos: { x: p1.x, y: p1.y - this.vertexRadius - loopR * 1.7 },
      };
    }

    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const dist = Math.max(EPS, Math.hypot(dx, dy));
    const ux = dx / dist;
    const uy = dy / dist;
    const nx = -uy;
    const ny = ux;

    const curved = this.directed && this._bidirectionalKeys.has(e.key);
    const padStart = this.vertexRadius + 1;
    const padEnd = this.vertexRadius + (this.directed ? 3 : 1);

    if (!curved) {
      const sx = p1.x + ux * padStart;
      const sy = p1.y + uy * padStart;
      const ex = p2.x - ux * padEnd;
      const ey = p2.y - uy * padEnd;
      return {
        isLoop: false,
        curved: false,
        sx,
        sy,
        ex,
        ey,
        tx: ux,
        ty: uy,
        labelPos: {
          x: (sx + ex) * 0.5 + nx * 14,
          y: (sy + ey) * 0.5 + ny * 14,
        },
      };
    }

    const mx = (p1.x + p2.x) * 0.5;
    const my = (p1.y + p2.y) * 0.5;
    const ctrlX = mx + nx * this.curveOffset * 2;
    const ctrlY = my + ny * this.curveOffset * 2;

    const sdX = ctrlX - p1.x;
    const sdY = ctrlY - p1.y;
    const sdL = Math.max(EPS, Math.hypot(sdX, sdY));
    const sx = p1.x + (sdX / sdL) * padStart;
    const sy = p1.y + (sdY / sdL) * padStart;

    const edX = p2.x - ctrlX;
    const edY = p2.y - ctrlY;
    const edL = Math.max(EPS, Math.hypot(edX, edY));
    const tx = edX / edL;
    const ty = edY / edL;
    const ex = p2.x - tx * padEnd;
    const ey = p2.y - ty * padEnd;

    // Quadratic midpoint at t = 0.5
    const midX = 0.25 * sx + 0.5 * ctrlX + 0.25 * ex;
    const midY = 0.25 * sy + 0.5 * ctrlY + 0.25 * ey;

    return {
      isLoop: false,
      curved: true,
      sx,
      sy,
      ctrlX,
      ctrlY,
      ex,
      ey,
      tx,
      ty,
      labelPos: {
        x: midX + nx * 12,
        y: midY + ny * 12,
      },
    };
  }

  getLocalBounds() {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const expand = (px, py) => {
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    };

    const rPad = this.vertexRadius + this.vertexStrokeWidth;
    for (const v of this.vertices) {
      const p = this.positions[v];
      if (!p) continue;
      expand(p.x - rPad, p.y - rPad);
      expand(p.x + rPad, p.y + rPad);
    }

    for (const e of this.edges) {
      const g = this._edgeGeometry(e);
      if (g.isLoop) {
        const loopPad = g.loopR + this.edgeWidth * 0.85 + (this.directed ? this.arrowSize * 0.5 : 0);
        expand(g.cx - loopPad, g.cy - loopPad);
        expand(g.cx + loopPad, g.cy + loopPad);
      } else if (g.curved) {
        const midX = 0.25 * g.sx + 0.5 * g.ctrlX + 0.25 * g.ex;
        const midY = 0.25 * g.sy + 0.5 * g.ctrlY + 0.25 * g.ey;
        expand(midX - 6, midY - 6);
        expand(midX + 6, midY + 6);
      }
      if (this.showWeights || e.label) {
        expand(g.labelPos.x - 16, g.labelPos.y - 10);
        expand(g.labelPos.x + 16, g.labelPos.y + 10);
      }
    }

    if (!Number.isFinite(minX)) {
      return { x: 0, y: 0, width: 0, height: 0 };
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
    ctx.save();

    // 1. Draw edges
    for (const e of this.edges) {
      const state = this.edgeStates[e.key] ?? 'idle';
      let stroke = e.color ?? this.edgeColor;
      let width = this.edgeWidth;
      if (state === 'active' || state === 'path') {
        stroke = this.activeColor;
        width = this.edgeWidth * 1.65;
      } else if (state === 'visited') {
        stroke = this.visitedColor;
        width = this.edgeWidth * 1.3;
      }

      const g = this._edgeGeometry(e);
      ctx.strokeStyle = stroke;
      ctx.lineWidth = width;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      if (g.isLoop) {
        ctx.beginPath();
        ctx.arc(g.cx, g.cy, g.loopR, 0, Math.PI * 2);
        ctx.stroke();

        if (this.directed) {
          const headLen = this.arrowSize;
          const headW = this.arrowSize * 0.55;
          const bx = g.ex - g.tx * headLen;
          const by = g.ey - g.ty * headLen;
          const px = -g.ty * headW;
          const py = g.tx * headW;
          ctx.fillStyle = stroke;
          ctx.beginPath();
          ctx.moveTo(g.ex, g.ey);
          ctx.lineTo(bx + px, by + py);
          ctx.lineTo(bx - px, by - py);
          ctx.closePath();
          ctx.fill();
        }
      } else {
        ctx.beginPath();
        ctx.moveTo(g.sx, g.sy);
        if (g.curved) {
          ctx.quadraticCurveTo(g.ctrlX, g.ctrlY, g.ex, g.ey);
        } else {
          ctx.lineTo(g.ex, g.ey);
        }
        ctx.stroke();

        if (this.directed) {
          const headLen = this.arrowSize;
          const headW = this.arrowSize * 0.55;
          const bx = g.ex - g.tx * headLen;
          const by = g.ey - g.ty * headLen;
          const px = -g.ty * headW;
          const py = g.tx * headW;
          ctx.fillStyle = stroke;
          ctx.beginPath();
          ctx.moveTo(g.ex, g.ey);
          ctx.lineTo(bx + px, by + py);
          ctx.lineTo(bx - px, by - py);
          ctx.closePath();
          ctx.fill();
        }
      }

      if (this.showWeights || e.label) {
        const text = e.label ? e.label : formatWeight(e.weight);
        const wFont = Math.max(12, Math.round(this.fontSize * 0.82));
        ctx.font = `600 ${wFont}px ${this.fontFamily}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const pillW = Math.max(20, text.length * wFont * 0.68 + 8);
        const pillH = wFont + 6;
        ctx.fillStyle = PALETTE.bg;
        ctx.fillRect(g.labelPos.x - pillW * 0.5, g.labelPos.y - pillH * 0.5, pillW, pillH);
        ctx.fillStyle = state === 'active' ? this.activeColor : this.weightColor;
        ctx.fillText(text, g.labelPos.x, g.labelPos.y);
      }
    }

    // 2. Draw vertices
    for (const v of this.vertices) {
      const p = this.positions[v];
      if (!p) continue;
      const state = this.vertexStates[v] ?? 'idle';
      const customColor = this.vertexColors[v];

      let stroke = customColor ?? this.vertexStroke;
      let strokeW = this.vertexStrokeWidth;
      let fill = this.vertexFill;

      if (state === 'active' || state === 'path') {
        stroke = customColor ?? this.activeColor;
        strokeW = this.vertexStrokeWidth * 1.5;
        fill = blendColorTowardBg(stroke, 0.16, this.vertexFill);
      } else if (state === 'visited') {
        stroke = customColor ?? this.visitedColor;
        strokeW = this.vertexStrokeWidth * 1.25;
        fill = blendColorTowardBg(stroke, 0.16, this.vertexFill);
      }

      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.arc(p.x, p.y, this.vertexRadius, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = stroke;
      ctx.lineWidth = strokeW;
      ctx.stroke();

      if (this.showLabels) {
        ctx.fillStyle = this.labelColor;
        ctx.font = `600 ${this.fontSize}px ${this.fontFamily}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(v, p.x, p.y);
      }
    }

    ctx.restore();
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const Ctor = this.constructor;
    const cloned = new Ctor({
      x: this.x,
      y: this.y,
      scaleX: this.scaleX,
      scaleY: this.scaleY,
      rotation: this.rotation,
      opacity: this.opacity,
      visible: this.visible,
      parallax: this.parallax,
      zIndex: this.zIndex,
      overlay: this.overlay,
      fpsStep: this.fpsStep,
      fpsPhase: this.fpsPhase,
      glowColor: this.glowColor,
      glowBlur: this.glowBlur,
      blendMode: this.blendMode,
      clipRect: this.clipRect ? deepClone(this.clipRect) : null,
      clipShape: this.clipShape ? deepClone(this.clipShape) : null,
      meta: this.meta ? deepClone(this.meta) : {},
      directed: this.directed,
      vertices: [...this.vertices],
      edges: this.edges.map((e) => ({
        from: e.from,
        to: e.to,
        weight: e.weight,
        ...(e.label != null ? { label: e.label } : {}),
        ...(e.color != null ? { color: e.color } : {}),
      })),
      layout: this.layout,
      vertexPositions: this.layout === 'custom' ? deepClone(this.positions) : undefined,
      seed: this.seed,
      width: this.width,
      height: this.height,
      root: this.root,
      partitions: this.partitions ? deepClone(this.partitions) : null,
      vertexRadius: this.vertexRadius,
      vertexFill: this.vertexFill,
      vertexStroke: this.vertexStroke,
      vertexStrokeWidth: this.vertexStrokeWidth,
      edgeColor: this.edgeColor,
      edgeWidth: this.edgeWidth,
      activeColor: this.activeColor,
      visitedColor: this.visitedColor,
      labelColor: this.labelColor,
      weightColor: this.weightColor,
      fontSize: this.fontSize,
      fontFamily: this.fontFamily,
      showLabels: this.showLabels,
      showWeights: this.showWeights,
      arrowSize: this.arrowSize,
      curveOffset: this.curveOffset,
    });
    cloned.positions = deepClone(this.positions);
    cloned.vertexStates = deepClone(this.vertexStates);
    cloned.vertexColors = deepClone(this.vertexColors);
    cloned.edgeStates = deepClone(this.edgeStates);
    cloned.activeEdges = deepClone(this.activeEdges);
    cloned.highlightedEdges = deepClone(this.highlightedEdges);
    cloned.progress = this.progress;
    cloned._scheduledPositions = null;
    cloned._scheduledBasePositions = null;
    return this._finalizeCopy(cloned, safeOpts);
  }
}

export class DiGraph extends MathGraph {
  constructor(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    super({
      ...safeOpts,
      directed: true,
    });
  }

  copy(opts = {}) {
    return super.copy(opts);
  }
}

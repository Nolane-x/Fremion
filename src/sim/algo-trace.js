/**
 * Pre-Baked Deterministic Algorithm Execution Visualizer (`AlgoTrace extends Node`)
 *
 * Pre-bakes deterministic execution steps into an immutable `SimTrace` for O(1) chaos-seek
 * scrubbing, `ShutterMotionBlur` sub-frame evaluation, and pentatonic `SimTrace.bindSfx()` audio.
 *
 * Supported algorithms:
 * - Sorting: 'quicksort' | 'mergesort' | 'heapsort' | 'insertion' (alias 'insertionsort')
 * - Graph / Grid pathfinding: 'bfs' | 'dfs' | 'dijkstra' | 'astar'
 * - Data structures: 'binary-heap'
 *
 * Constitutional laws:
 * - 100% browser-safe pure JS ESM (zero static `node:*`, `render/*`, `studio/*`, unseeded randomness, or wall-clock timers).
 * - All labels/strings normalized via `.normalize('NFC')`.
 * - Bundled typography & Obsidian Editorial monochrome ramp + <= 2 surgical accents.
 */

import { Node, deepClone, transformPoint } from '../core/node.js';
import { PALETTE, TYPOGRAPHY, LAYOUT } from '../core/palette.js';
import { clamp, lerp } from '../core/easing.js';
import { createPrng, deriveSeed } from '../core/prng.js';
import { computeSpatialPan, DEFAULT_MAX_AUTO_PAN } from '../audio/spatial.js';
import { resolveFontFamily } from '../primitives/text-node.js';
import { SimTrace } from './sim-trace.js';

export const ALGO_SORT_ALGORITHMS = Object.freeze([
  'quicksort',
  'mergesort',
  'heapsort',
  'insertion',
]);

export const ALGO_GRAPH_ALGORITHMS = Object.freeze([
  'bfs',
  'dfs',
  'dijkstra',
  'astar',
]);

export const ALGO_DS_ALGORITHMS = Object.freeze([
  'binary-heap',
]);

export const ALGO_TRACE_ALGORITHMS = Object.freeze([
  ...ALGO_SORT_ALGORITHMS,
  ...ALGO_GRAPH_ALGORITHMS,
  ...ALGO_DS_ALGORITHMS,
]);

const SORT_SET = new Set(ALGO_SORT_ALGORITHMS);
const GRAPH_SET = new Set(ALGO_GRAPH_ALGORITHMS);
const DS_SET = new Set(ALGO_DS_ALGORITHMS);

const SORT_ROLE = Object.freeze({
  IDLE: 0,
  COMPARE: 1,
  SWAP: 2,
  PIVOT: 3,
  WRITE: 4,
  SORTED: 5,
});

const GRAPH_STATE = Object.freeze({
  UNVISITED: 0,
  FRONTIER: 1,
  VISITED: 2,
  CURRENT: 3,
  PATH: 4,
});

const HEAP_ROLE = Object.freeze({
  IDLE: 0,
  COMPARE: 1,
  SWAP: 2,
  PIVOT: 3,
  EXTRACT: 4,
});

function nfc(str) {
  return String(str ?? '').normalize('NFC');
}

function normZero(v) {
  return v === 0 ? 0 : v;
}

function normalizeAlgorithmName(raw) {
  if (typeof raw !== 'string') {
    throw new TypeError(`AlgoTrace algorithm must be a string, got ${raw === null ? 'null' : typeof raw}`);
  }
  const key = raw.normalize('NFC').trim().toLowerCase();
  if (key === 'insertionsort' || key === 'insertion-sort') {
    return 'insertion';
  }
  if (!SORT_SET.has(key) && !GRAPH_SET.has(key) && !DS_SET.has(key)) {
    throw new RangeError(
      `AlgoTrace unknown algorithm "${raw}". Expected one of: ${ALGO_TRACE_ALGORITHMS.join(', ')}`,
    );
  }
  return key;
}

function getAlgorithmCategory(algorithm) {
  if (SORT_SET.has(algorithm)) return 'sort';
  if (GRAPH_SET.has(algorithm)) return 'graph';
  return 'data-structure';
}

function isArrayOrTypedArray(val) {
  return Array.isArray(val) || (ArrayBuffer.isView(val) && !(val instanceof DataView));
}

function validateSortValues(opts, seed) {
  let values;
  if (opts.values !== undefined || opts.array !== undefined) {
    const raw = opts.values ?? opts.array;
    if (!isArrayOrTypedArray(raw)) {
      throw new TypeError('AlgoTrace sorting values must be an Array or TypedArray');
    }
    if (raw.length < 2 || raw.length > 64) {
      throw new RangeError(`AlgoTrace sorting values length must be in [2, 64], got ${raw.length}`);
    }
    values = new Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      const v = raw[i];
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        throw new RangeError(`AlgoTrace sorting values[${i}] must be a finite number, got ${v}`);
      }
      values[i] = normZero(v);
    }
  } else {
    const count = opts.count ?? 16;
    if (!Number.isInteger(count) || count < 2 || count > 64) {
      throw new RangeError(`AlgoTrace sorting count must be an integer in [2, 64], got ${count}`);
    }
    const prng = createPrng(deriveSeed(seed, 'sort_init'));
    const base = Array.from({ length: count }, (_, i) => i + 1);
    values = prng.shuffle(base);
    let alreadySorted = true;
    for (let i = 1; i < values.length; i++) {
      if (values[i] < values[i - 1]) {
        alreadySorted = false;
        break;
      }
    }
    if (alreadySorted && count >= 2) {
      const tmp = values[0];
      values[0] = values[count - 1];
      values[count - 1] = tmp;
    }
  }
  return values;
}

function computeValueRanks(values) {
  const sorted = values
    .map((v, idx) => ({ v, idx }))
    .sort((a, b) => (a.v - b.v) || (a.idx - b.idx));
  const ranks = new Array(values.length);
  const valueToRank = new Map();
  let uniqueRank = -1;
  let prevVal = NaN;
  for (let r = 0; r < sorted.length; r++) {
    ranks[sorted[r].idx] = r;
    const val = sorted[r].v;
    if (r === 0 || val !== prevVal) {
      uniqueRank++;
      valueToRank.set(val, uniqueRank);
      prevVal = val;
    }
  }
  const minVal = sorted[0].v;
  const maxVal = sorted[sorted.length - 1].v;
  const uniqueCount = Math.max(1, uniqueRank + 1);
  return { ranks, valueToRank, uniqueCount, minVal, maxVal };
}

function generateSortSteps(algorithm, initialValues) {
  const n = initialValues.length;
  const arr = initialValues.slice();
  const sortedMask = new Array(n).fill(0);
  const steps = [];
  let comparisons = 0;
  let swaps = 0;

  const pushStep = (type, activeA = -1, activeB = -1, pivotIdx = -1, extra = null) => {
    steps.push({
      type,
      array: arr.slice(),
      activeA,
      activeB,
      pivotIdx,
      sortedMask: sortedMask.slice(),
      comparisons,
      swaps,
      swapFrom: extra?.swapFrom ?? -1,
      swapTo: extra?.swapTo ?? -1,
      movedValue: extra?.movedValue ?? null,
    });
  };

  pushStep('init');

  const swapIndices = (i, j, pivotIdx = -1) => {
    if (i === j) return;
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
    swaps++;
    pushStep('swap', i, j, pivotIdx, {
      swapFrom: i,
      swapTo: j,
      movedValue: arr[i],
    });
  };

  if (algorithm === 'insertion') {
    sortedMask[0] = 1;
    for (let i = 1; i < n; i++) {
      const key = arr[i];
      pushStep('pivot', i, -1, i, { movedValue: key });
      let j = i - 1;
      while (j >= 0) {
        comparisons++;
        pushStep('compare', j, j + 1, i, { movedValue: arr[j] });
        if (arr[j] > key) {
          arr[j + 1] = arr[j];
          swaps++;
          pushStep('write', j + 1, j, i, { movedValue: arr[j + 1] });
          j--;
        } else {
          break;
        }
      }
      arr[j + 1] = key;
      swaps++;
      for (let k = 0; k <= i; k++) sortedMask[k] = 1;
      pushStep('write', j + 1, i, -1, { movedValue: key });
    }
  } else if (algorithm === 'quicksort') {
    const qs = (lo, hi) => {
      if (lo > hi) return;
      if (lo === hi) {
        sortedMask[lo] = 1;
        return;
      }
      const pivotVal = arr[hi];
      pushStep('pivot', hi, -1, hi, { movedValue: pivotVal });
      let i = lo;
      for (let j = lo; j < hi; j++) {
        comparisons++;
        pushStep('compare', j, hi, hi, { movedValue: arr[j] });
        if (arr[j] <= pivotVal) {
          if (i !== j) {
            swapIndices(i, j, hi);
          }
          i++;
        }
      }
      if (i !== hi) {
        swapIndices(i, hi, i);
      }
      sortedMask[i] = 1;
      pushStep('pivot', i, -1, i, { movedValue: arr[i] });
      qs(lo, i - 1);
      qs(i + 1, hi);
    };
    qs(0, n - 1);
  } else if (algorithm === 'mergesort') {
    const aux = new Array(n);
    const ms = (lo, hi) => {
      if (lo >= hi) return;
      const mid = (lo + hi) >> 1;
      pushStep('pivot', mid, -1, mid, { movedValue: arr[mid] });
      ms(lo, mid);
      ms(mid + 1, hi);

      for (let k = lo; k <= hi; k++) aux[k] = arr[k];
      let i = lo;
      let j = mid + 1;
      const isFinalMerge = lo === 0 && hi === n - 1;
      for (let k = lo; k <= hi; k++) {
        if (i > mid) {
          arr[k] = aux[j++];
          swaps++;
          if (isFinalMerge) sortedMask[k] = 1;
          pushStep('write', k, j - 1, mid, { movedValue: arr[k] });
        } else if (j > hi) {
          arr[k] = aux[i++];
          swaps++;
          if (isFinalMerge) sortedMask[k] = 1;
          pushStep('write', k, i - 1, mid, { movedValue: arr[k] });
        } else {
          comparisons++;
          pushStep('compare', i, j, mid, { movedValue: aux[i] <= aux[j] ? aux[i] : aux[j] });
          if (aux[i] <= aux[j]) {
            arr[k] = aux[i++];
          } else {
            arr[k] = aux[j++];
          }
          swaps++;
          if (isFinalMerge) sortedMask[k] = 1;
          pushStep('write', k, -1, mid, { movedValue: arr[k] });
        }
      }
    };
    ms(0, n - 1);
  } else if (algorithm === 'heapsort') {
    const siftDown = (start, heapEnd) => {
      let root = start;
      while (2 * root + 1 < heapEnd) {
        const left = 2 * root + 1;
        const right = left + 1;
        let largest = root;

        comparisons++;
        pushStep('compare', left, largest, root, { movedValue: arr[left] });
        if (arr[left] > arr[largest]) largest = left;

        if (right < heapEnd) {
          comparisons++;
          pushStep('compare', right, largest, root, { movedValue: arr[right] });
          if (arr[right] > arr[largest]) largest = right;
        }

        if (largest === root) break;
        swapIndices(root, largest, root);
        root = largest;
      }
    };

    for (let i = Math.floor(n / 2) - 1; i >= 0; i--) {
      pushStep('pivot', i, -1, i, { movedValue: arr[i] });
      siftDown(i, n);
    }

    for (let end = n - 1; end > 0; end--) {
      swapIndices(0, end, 0);
      sortedMask[end] = 1;
      siftDown(0, end);
    }
    sortedMask[0] = 1;
  }

  for (let k = 0; k < n; k++) sortedMask[k] = 1;
  pushStep('sorted');
  return steps;
}

function buildGraphModel(opts, seed, panelW, panelH) {
  const hasExplicitGraph = opts.nodes !== undefined || opts.edges !== undefined;
  const hasGrid = opts.cols !== undefined || opts.rows !== undefined;

  if (hasExplicitGraph && hasGrid) {
    throw new RangeError('AlgoTrace graph mode accepts either explicit nodes/edges OR cols/rows grid, not both');
  }

  const padX = 76;
  const padY = 64;
  const usableW = Math.max(120, panelW - padX * 2);
  const usableH = Math.max(100, panelH - padY * 2);

  if (hasExplicitGraph) {
    if (!Array.isArray(opts.nodes) || opts.nodes.length === 0) {
      throw new RangeError('AlgoTrace graph opts.nodes must be a non-empty Array');
    }
    if (!Array.isArray(opts.edges)) {
      throw new TypeError('AlgoTrace graph opts.edges must be an Array');
    }

    const idToIdx = new Map();
    const rawNodes = opts.nodes.map((raw, idx) => {
      if (!raw || typeof raw !== 'object') {
        throw new TypeError(`AlgoTrace graph node[${idx}] must be an object`);
      }
      const id = raw.id !== undefined && raw.id !== null ? nfc(raw.id) : String(idx);
      if (!id || idToIdx.has(id)) {
        throw new RangeError(`AlgoTrace graph duplicate or empty node id "${id}"`);
      }
      idToIdx.set(id, idx);
      const angle = (idx / opts.nodes.length) * Math.PI * 2 - Math.PI * 0.5;
      const rx = usableW * 0.36;
      const ry = usableH * 0.36;
      const rawX = raw.x !== undefined ? Number(raw.x) : Math.cos(angle) * rx;
      const rawY = raw.y !== undefined ? Number(raw.y) : Math.sin(angle) * ry;
      if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) {
        throw new RangeError(`AlgoTrace graph node "${id}" has non-finite coordinates`);
      }
      return {
        idx,
        id,
        label: raw.label !== undefined ? nfc(raw.label) : id,
        rawX,
        rawY,
      };
    });

    // Normalize coordinates cleanly into local bounds if coordinates are outside panel
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const n of rawNodes) {
      if (n.rawX < minX) minX = n.rawX;
      if (n.rawX > maxX) maxX = n.rawX;
      if (n.rawY < minY) minY = n.rawY;
      if (n.rawY > maxY) maxY = n.rawY;
    }
    const spanX = maxX - minX;
    const spanY = maxY - minY;
    const needsRescale = minX < -usableW * 0.5 || maxX > usableW * 0.5 || minY < -usableH * 0.5 || maxY > usableH * 0.5;

    const nodes = rawNodes.map((n) => {
      let x = n.rawX;
      let y = n.rawY;
      if (needsRescale) {
        x = spanX > 1e-6 ? ((n.rawX - minX) / spanX - 0.5) * usableW : 0;
        y = spanY > 1e-6 ? ((n.rawY - minY) / spanY - 0.5) * usableH : 0;
      }
      return {
        idx: n.idx,
        id: n.id,
        label: n.label,
        x: normZero(x),
        y: normZero(y),
        rawX: n.rawX,
        rawY: n.rawY,
      };
    });

    const directed = Boolean(opts.directed ?? false);
    const adj = Array.from({ length: nodes.length }, () => []);
    const edges = [];

    for (let i = 0; i < opts.edges.length; i++) {
      const e = opts.edges[i];
      if (!e || typeof e !== 'object') {
        throw new TypeError(`AlgoTrace graph edge[${i}] must be an object`);
      }
      const fromId = nfc(e.from ?? e.source ?? e.u);
      const toId = nfc(e.to ?? e.target ?? e.v);
      const u = idToIdx.get(fromId);
      const v = idToIdx.get(toId);
      if (u === undefined || v === undefined) {
        throw new RangeError(`AlgoTrace graph edge[${i}] references unknown node ("${fromId}" -> "${toId}")`);
      }
      const weight = e.weight !== undefined ? Number(e.weight) : 1;
      if (!Number.isFinite(weight) || weight <= 0) {
        throw new RangeError(`AlgoTrace graph edge[${i}] weight must be finite > 0, got ${weight}`);
      }
      edges.push({ from: u, to: v, weight, directed });
      adj[u].push({ to: v, weight });
      if (!directed && u !== v) {
        adj[v].push({ to: u, weight });
      }
    }

    for (const list of adj) {
      list.sort((a, b) => a.to - b.to);
    }

    const startKey = opts.start !== undefined ? nfc(opts.start) : nodes[0].id;
    const goalKey = opts.goal !== undefined ? nfc(opts.goal) : nodes[nodes.length - 1].id;
    const startIdx = idToIdx.get(startKey);
    const goalIdx = idToIdx.get(goalKey);
    if (startIdx === undefined || goalIdx === undefined) {
      throw new RangeError(`AlgoTrace graph invalid start ("${opts.start}") or goal ("${opts.goal}")`);
    }

    return {
      isGrid: false,
      cols: 0,
      rows: 0,
      nodes,
      edges,
      adj,
      idToIdx,
      startIdx,
      goalIdx,
      walls: new Set(),
    };
  }

  // Grid mode (explicit cols/rows or deterministic default)
  const cols = opts.cols ?? 8;
  const rows = opts.rows ?? 5;
  if (!Number.isInteger(cols) || cols < 2 || cols > 24 || !Number.isInteger(rows) || rows < 2 || rows > 16) {
    throw new RangeError(`AlgoTrace grid cols/rows must be integers in [2..24] x [2..16], got ${cols}x${rows}`);
  }

  const nodeIdAt = (c, r) => `${c},${r}`;
  const cellToIdx = (c, r) => r * cols + c;

  const parseCoord = (spec, fallback) => {
    const val = spec ?? fallback;
    if (typeof val === 'number' && Number.isInteger(val)) {
      if (val < 0 || val >= cols * rows) {
        throw new RangeError(`AlgoTrace grid index ${val} out of bounds [0, ${cols * rows - 1}]`);
      }
      return val;
    }
    if (Array.isArray(val) && val.length === 2) {
      const [c, r] = val;
      if (!Number.isInteger(c) || !Number.isInteger(r) || c < 0 || c >= cols || r < 0 || r >= rows) {
        throw new RangeError(`AlgoTrace grid coord [${c}, ${r}] out of bounds`);
      }
      return cellToIdx(c, r);
    }
    if (val && typeof val === 'object' && Number.isInteger(val.col) && Number.isInteger(val.row)) {
      if (val.col < 0 || val.col >= cols || val.row < 0 || val.row >= rows) {
        throw new RangeError(`AlgoTrace grid coord (${val.col}, ${val.row}) out of bounds`);
      }
      return cellToIdx(val.col, val.row);
    }
    if (typeof val === 'string') {
      const parts = val.split(',').map((s) => Number(s.trim()));
      if (parts.length === 2 && Number.isInteger(parts[0]) && Number.isInteger(parts[1])) {
        if (parts[0] >= 0 && parts[0] < cols && parts[1] >= 0 && parts[1] < rows) {
          return cellToIdx(parts[0], parts[1]);
        }
      }
    }
    throw new RangeError(`AlgoTrace grid invalid start/goal coordinate: ${String(val)}`);
  };

  const startIdx = parseCoord(opts.start, [0, Math.floor(rows / 2)]);
  const goalIdx = parseCoord(opts.goal, [cols - 1, Math.floor(rows / 2)]);

  const walls = new Set();
  if (opts.walls !== undefined) {
    if (!Array.isArray(opts.walls)) {
      throw new TypeError('AlgoTrace grid walls must be an Array');
    }
    for (const w of opts.walls) {
      walls.add(parseCoord(w));
    }
  } else if (!hasGrid) {
    // Deterministic decorative obstacles guaranteeing open corridor
    const prng = createPrng(deriveSeed(seed, 'grid_walls'));
    for (let c = 1; c < cols - 1; c++) {
      for (let r = 0; r < rows; r++) {
        const idx = cellToIdx(c, r);
        if (idx === startIdx || idx === goalIdx) continue;
        if (r === Math.floor(rows / 2) && c % 2 === 1) continue;
        if (prng.bool(0.18)) walls.add(idx);
      }
    }
    // Ensure middle wall barrier with guaranteed passage
    const midCol = Math.floor(cols / 2);
    for (let r = 0; r < rows - 1; r++) {
      const idx = cellToIdx(midCol, r);
      if (idx !== startIdx && idx !== goalIdx) walls.add(idx);
    }
    walls.delete(cellToIdx(midCol, rows - 1));
  }

  if (walls.has(startIdx) || walls.has(goalIdx)) {
    throw new RangeError('AlgoTrace grid start/goal cannot be placed on a wall');
  }

  const nodes = [];
  const idToIdx = new Map();
  const cellStepX = usableW / Math.max(1, cols - 1);
  const cellStepY = usableH / Math.max(1, rows - 1);

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = cellToIdx(c, r);
      const id = nodeIdAt(c, r);
      const x = normZero((c - (cols - 1) * 0.5) * cellStepX);
      const y = normZero((r - (rows - 1) * 0.5) * cellStepY);
      idToIdx.set(id, idx);
      nodes.push({
        idx,
        id,
        label: id,
        col: c,
        row: r,
        x,
        y,
        rawX: c,
        rawY: r,
        isWall: walls.has(idx),
      });
    }
  }

  const adj = Array.from({ length: nodes.length }, () => []);
  const edges = [];
  const dirs = [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
  ];

  let weightGrid = null;
  if (opts.weights !== undefined && opts.weights !== null) {
    if (!isArrayOrTypedArray(opts.weights)) {
      throw new TypeError('AlgoTrace grid weights must be an Array or TypedArray');
    }
    const expectedCells = cols * rows;
    if (opts.weights.length < expectedCells) {
      throw new RangeError(`AlgoTrace grid weights length (${opts.weights.length}) must be >= cols * rows (${expectedCells})`);
    }
    for (let i = 0; i < expectedCells; i++) {
      const wVal = opts.weights[i];
      if (typeof wVal !== 'number' || !Number.isFinite(wVal) || wVal <= 0) {
        throw new RangeError(`AlgoTrace grid weights[${i}] must be a finite number > 0, got ${wVal}`);
      }
    }
    weightGrid = opts.weights;
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const u = cellToIdx(c, r);
      if (walls.has(u)) continue;
      for (const [dc, dr] of dirs) {
        const nc = c + dc;
        const nr = r + dr;
        if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
        const v = cellToIdx(nc, nr);
        if (walls.has(v)) continue;
        const w = weightGrid ? Number(weightGrid[v]) : 1;
        adj[u].push({ to: v, weight: w });
        if (u < v) {
          edges.push({ from: u, to: v, weight: w, directed: false });
        }
      }
    }
  }

  return {
    isGrid: true,
    cols,
    rows,
    nodes,
    edges,
    adj,
    idToIdx,
    startIdx,
    goalIdx,
    walls,
  };
}

function generateGraphSteps(algorithm, graph, allowUnreachable = false) {
  const V = graph.nodes.length;
  const states = new Array(V).fill(GRAPH_STATE.UNVISITED);
  const parent = new Array(V).fill(-1);
  const gCost = new Array(V).fill(Infinity);
  const fCost = new Array(V).fill(Infinity);
  const steps = [];

  // Admissible heuristic scale for A* across arbitrary weights & coordinates
  let minRatio = Infinity;
  for (const e of graph.edges) {
    const u = graph.nodes[e.from];
    const v = graph.nodes[e.to];
    const d = Math.hypot(v.rawX - u.rawX, v.rawY - u.rawY);
    if (d > 1e-6) {
      minRatio = Math.min(minRatio, e.weight / d);
    }
  }
  const hScale = Number.isFinite(minRatio) ? minRatio * 0.9999 : 0;
  const heuristic = (idx) => {
    const a = graph.nodes[idx];
    const b = graph.nodes[graph.goalIdx];
    return hScale * Math.hypot(b.rawX - a.rawX, b.rawY - a.rawY);
  };

  const pushStep = (type, currentIdx, frontierSnapshot, relaxedEdge = null, path = []) => {
    steps.push({
      type,
      states: states.slice(),
      parent: parent.slice(),
      gCost: gCost.slice(),
      fCost: fCost.slice(),
      currentIdx,
      frontier: frontierSnapshot.slice(),
      relaxedEdge,
      path: path.slice(),
    });
  };

  gCost[graph.startIdx] = 0;
  fCost[graph.startIdx] = algorithm === 'astar' ? heuristic(graph.startIdx) : 0;
  states[graph.startIdx] = GRAPH_STATE.FRONTIER;
  pushStep('init', graph.startIdx, [graph.startIdx]);

  let reached = false;

  if (algorithm === 'bfs' || algorithm === 'dfs') {
    const container = [graph.startIdx];
    const visited = new Set();
    if (algorithm === 'bfs') visited.add(graph.startIdx);

    while (container.length > 0) {
      const u = algorithm === 'bfs' ? container.shift() : container.pop();
      if (algorithm === 'dfs') {
        if (visited.has(u)) continue;
        visited.add(u);
      }

      states[u] = GRAPH_STATE.CURRENT;
      pushStep('visit', u, container);

      if (u === graph.goalIdx) {
        reached = true;
        states[u] = GRAPH_STATE.VISITED;
        break;
      }

      const neighbors = graph.adj[u];
      const iterList = algorithm === 'dfs' ? neighbors.slice().reverse() : neighbors;
      for (const edge of iterList) {
        const v = edge.to;
        if (!visited.has(v)) {
          if (algorithm === 'bfs') visited.add(v);
          const oldCost = gCost[v];
          const newCost = gCost[u] + edge.weight;
          if (algorithm === 'dfs') {
            if (v !== graph.startIdx) {
              parent[v] = u;
            }
            gCost[v] = newCost;
            fCost[v] = newCost;
          } else {
            if (parent[v] === -1 && v !== graph.startIdx) {
              parent[v] = u;
            }
            gCost[v] = newCost;
            fCost[v] = newCost;
          }
          states[v] = GRAPH_STATE.FRONTIER;
          container.push(v);
          if (newCost < oldCost) {
            pushStep('relax', u, container, { from: u, to: v, oldCost, newCost });
          }
        }
      }
      states[u] = GRAPH_STATE.VISITED;
    }
  } else {
    // Dijkstra / A*
    const closed = new Set();
    const open = [graph.startIdx];
    const inOpen = new Set([graph.startIdx]);

    while (open.length > 0) {
      open.sort((a, b) => (fCost[a] - fCost[b]) || (gCost[a] - gCost[b]) || (a - b));
      const u = open.shift();
      inOpen.delete(u);
      if (closed.has(u)) continue;
      closed.add(u);

      states[u] = GRAPH_STATE.CURRENT;
      pushStep('visit', u, open);

      if (u === graph.goalIdx) {
        reached = true;
        states[u] = GRAPH_STATE.VISITED;
        break;
      }

      for (const edge of graph.adj[u]) {
        const v = edge.to;
        if (closed.has(v)) continue;
        const tentativeG = gCost[u] + edge.weight;
        if (tentativeG + 1e-12 < gCost[v]) {
          const oldCost = gCost[v];
          gCost[v] = tentativeG;
          fCost[v] = algorithm === 'astar' ? tentativeG + heuristic(v) : tentativeG;
          parent[v] = u;
          states[v] = GRAPH_STATE.FRONTIER;
          if (!inOpen.has(v)) {
            open.push(v);
            inOpen.add(v);
          }
          pushStep('relax', u, open, { from: u, to: v, oldCost, newCost: tentativeG });
        }
      }
      states[u] = GRAPH_STATE.VISITED;
    }
  }

  if (!reached) {
    if (!allowUnreachable) {
      throw new RangeError(
        `AlgoTrace graph start ("${graph.nodes[graph.startIdx].id}") and goal ("${graph.nodes[graph.goalIdx].id}") are disconnected`,
      );
    }
    pushStep('converge', -1, [], null, []);
    return { steps, path: [], pathIds: [] };
  }

  const path = [];
  let curr = graph.goalIdx;
  const guard = new Set();
  while (curr !== -1 && !guard.has(curr)) {
    guard.add(curr);
    path.push(curr);
    if (curr === graph.startIdx) break;
    curr = parent[curr];
  }
  path.reverse();

  for (const idx of path) {
    states[idx] = GRAPH_STATE.PATH;
  }
  pushStep('converge', graph.goalIdx, [], null, path);

  return {
    steps,
    path,
    pathIds: path.map((idx) => graph.nodes[idx].id),
  };
}

function generateBinaryHeapSteps(opts, seed) {
  const heapType = opts.heapType === 'max' ? 'max' : 'min';
  if (opts.heapType !== undefined && opts.heapType !== 'min' && opts.heapType !== 'max') {
    throw new RangeError(`AlgoTrace binary-heap heapType must be 'min' or 'max', got ${opts.heapType}`);
  }
  const cmp = heapType === 'min' ? (a, b) => a < b : (a, b) => a > b;

  let operations;
  if (opts.operations !== undefined) {
    if (!Array.isArray(opts.operations) || opts.operations.length === 0) {
      throw new RangeError('AlgoTrace binary-heap operations must be a non-empty Array');
    }
    operations = opts.operations;
  } else if (opts.values !== undefined) {
    if (!isArrayOrTypedArray(opts.values)) {
      throw new TypeError('AlgoTrace binary-heap values must be an Array or TypedArray');
    }
    if (opts.values.length < 1 || opts.values.length > 31) {
      throw new RangeError(`AlgoTrace binary-heap values length must be in [1, 31], got ${opts.values.length}`);
    }
    operations = [];
    for (let i = 0; i < opts.values.length; i++) {
      const v = opts.values[i];
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        throw new RangeError(`AlgoTrace binary-heap values[${i}] must be finite, got ${v}`);
      }
      operations.push({ op: 'insert', value: v });
    }
    const extracts = Math.min(3, Math.floor(opts.values.length / 2));
    for (let i = 0; i < extracts; i++) {
      operations.push({ op: heapType === 'min' ? 'extractMin' : 'extractMax' });
    }
  } else {
    const prng = createPrng(deriveSeed(seed, 'heap_init'));
    const count = opts.count ?? 9;
    if (!Number.isInteger(count) || count < 2 || count > 31) {
      throw new RangeError(`AlgoTrace binary-heap count must be an integer in [2, 31], got ${count}`);
    }
    const vals = prng.shuffle(Array.from({ length: count }, (_, i) => (i + 1) * 5));
    operations = vals.map((v) => ({ op: 'insert', value: v }));
    const extractOp = heapType === 'min' ? 'extractMin' : 'extractMax';
    operations.push({ op: extractOp }, { op: extractOp });
  }

  const heap = [];
  const extracted = [];
  const steps = [];
  let maxSize = 1;

  const pushStep = (type, activeA = -1, activeB = -1, pivotIdx = -1, opLabel = '') => {
    maxSize = Math.max(maxSize, heap.length);
    steps.push({
      type,
      heap: heap.slice(),
      extracted: extracted.slice(),
      activeA,
      activeB,
      pivotIdx,
      opLabel: nfc(opLabel),
      heapType,
    });
  };

  pushStep('init', -1, -1, -1, 'Khởi tạo Heap');

  const siftUp = (startIdx) => {
    let idx = startIdx;
    while (idx > 0) {
      const p = (idx - 1) >> 1;
      pushStep('compare', idx, p, p, `So sánh [${idx}] và [${p}]`);
      if (cmp(heap[idx], heap[p])) {
        const tmp = heap[idx];
        heap[idx] = heap[p];
        heap[p] = tmp;
        pushStep('swap', idx, p, p, `Đổi chỗ [${idx}] <-> [${p}]`);
        idx = p;
      } else {
        break;
      }
    }
  };

  const siftDown = (startIdx) => {
    let idx = startIdx;
    while (2 * idx + 1 < heap.length) {
      const left = 2 * idx + 1;
      const right = left + 1;
      let best = idx;
      pushStep('compare', left, best, idx, `So sánh [${left}] và [${best}]`);
      if (cmp(heap[left], heap[best])) best = left;
      if (right < heap.length) {
        pushStep('compare', right, best, idx, `So sánh [${right}] và [${best}]`);
        if (cmp(heap[right], heap[best])) best = right;
      }
      if (best === idx) break;
      const tmp = heap[idx];
      heap[idx] = heap[best];
      heap[best] = tmp;
      pushStep('swap', idx, best, best, `Đổi chỗ [${idx}] <-> [${best}]`);
      idx = best;
    }
  };

  for (let i = 0; i < operations.length; i++) {
    const spec = operations[i];
    if (!spec || typeof spec !== 'object') {
      throw new TypeError(`AlgoTrace binary-heap operation[${i}] must be an object`);
    }
    const op = String(spec.op ?? '').trim();
    if (op === 'insert') {
      const val = spec.value;
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        throw new RangeError(`AlgoTrace binary-heap insert[${i}] requires finite value, got ${val}`);
      }
      heap.push(normZero(val));
      const idx = heap.length - 1;
      pushStep('insert', idx, -1, idx, `Chèn ${val}`);
      siftUp(idx);
    } else if (op === 'extractMin' || op === 'extractMax' || op === 'extract') {
      if (heap.length === 0) {
        throw new RangeError(`AlgoTrace binary-heap operation[${i}] (${op}) on empty heap`);
      }
      const rootVal = heap[0];
      extracted.push(rootVal);
      if (heap.length === 1) {
        heap.pop();
        pushStep('extract', 0, -1, -1, `Lấy ${rootVal}`);
      } else {
        heap[0] = heap.pop();
        pushStep('extract', 0, heap.length, 0, `Lấy ${rootVal}`);
        siftDown(0);
      }
    } else if (op === 'heapify') {
      if (!isArrayOrTypedArray(spec.values) || spec.values.length === 0) {
        throw new RangeError(`AlgoTrace binary-heap heapify[${i}] requires non-empty values array or TypedArray`);
      }
      heap.length = 0;
      for (let k = 0; k < spec.values.length; k++) {
        const v = spec.values[k];
        if (typeof v !== 'number' || !Number.isFinite(v)) {
          throw new RangeError(`AlgoTrace binary-heap heapify value must be finite, got ${v}`);
        }
        heap.push(normZero(v));
      }
      pushStep('insert', -1, -1, -1, 'Heapify');
      for (let k = Math.floor(heap.length / 2) - 1; k >= 0; k--) {
        siftDown(k);
      }
    } else {
      throw new RangeError(`AlgoTrace binary-heap unknown op "${op}" at index ${i}`);
    }
  }

  pushStep('settled', -1, -1, -1, 'Hoàn tất Heap');
  return { steps, maxSize, heapType };
}

function verifyHeapInvariant(heap, heapType = 'min') {
  const cmp = heapType === 'min' ? (p, c) => p <= c : (p, c) => p >= c;
  for (let i = 0; i < heap.length; i++) {
    const l = 2 * i + 1;
    const r = 2 * i + 2;
    if (l < heap.length && !cmp(heap[i], heap[l])) return false;
    if (r < heap.length && !cmp(heap[i], heap[r])) return false;
  }
  return true;
}

export class AlgoTrace extends Node {
  constructor(opts = {}) {
    if (!opts || typeof opts !== 'object' || Array.isArray(opts)) {
      throw new TypeError('AlgoTrace constructor requires an options object');
    }
    const algorithm = normalizeAlgorithmName(opts.algorithm);
    super({
      idPrefix: 'algo',
      ...opts,
      isTimeDependent: true,
    });
    this.isTimeDependent = true;

    const fps = opts.fps ?? LAYOUT.fps;
    if (typeof fps !== 'number' || !Number.isFinite(fps) || fps <= 0) {
      throw new RangeError(`AlgoTrace fps must be finite > 0, got ${fps}`);
    }

    const seedRaw = opts.seed ?? 1337;
    if (typeof seedRaw !== 'number' || !Number.isFinite(seedRaw)) {
      throw new TypeError(`AlgoTrace seed must be a finite number, got ${seedRaw}`);
    }
    const seed = seedRaw >>> 0;

    const width = opts.width ?? 1080;
    const height = opts.height ?? 520;
    if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0) {
      throw new RangeError(`AlgoTrace width must be finite > 0, got ${width}`);
    }
    if (typeof height !== 'number' || !Number.isFinite(height) || height <= 0) {
      throw new RangeError(`AlgoTrace height must be finite > 0, got ${height}`);
    }

    const framesPerStep = opts.framesPerStep ?? 4;
    if (!Number.isInteger(framesPerStep) || framesPerStep < 1) {
      throw new RangeError(`AlgoTrace framesPerStep must be an integer >= 1, got ${framesPerStep}`);
    }

    if (opts.durationInFrames !== undefined) {
      if (!Number.isInteger(opts.durationInFrames) || opts.durationInFrames < 1) {
        throw new RangeError(`AlgoTrace durationInFrames must be an integer >= 1, got ${opts.durationInFrames}`);
      }
    }

    this.algorithm = algorithm;
    this.category = getAlgorithmCategory(algorithm);
    this.fps = fps;
    this.seed = seed;
    this.width = width;
    this.height = height;
    this.framesPerStep = framesPerStep;
    this._title = opts.title != null ? nfc(opts.title) : nfc(algorithm.toUpperCase());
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
    this.accentColor = opts.accentColor ?? PALETTE.accentAmber;
    this.secondaryColor = opts.secondaryColor ?? PALETTE.accentSlate;
    this.fontFamily = resolveFontFamily(opts.fontFamily ?? 'mono', TYPOGRAPHY.mono);
    this.showTelemetry = opts.showTelemetry !== false;

    this._opts = opts;
    this._requestedDurationInFrames = opts.durationInFrames ?? null;
    this.durationInFrames = opts.durationInFrames ?? null;
    this._trace = null;
    this._steps = [];
    this._stepFrameMap = [];
    this._graph = null;
    this._graphPath = [];
    this._graphPathIds = [];
    this._heapType = 'min';
    this._maxHeapSize = 0;
    this._sortBounds = null;
    this._entityIds = [];
    this._entityIndexById = new Map();

    if (opts.autoBake !== false) {
      this.bake(this._requestedDurationInFrames);
    }
  }

  get trace() {
    return this._trace;
  }

  bake(durationInFramesOverride = null) {
    if (durationInFramesOverride !== null && durationInFramesOverride !== undefined) {
      if (!Number.isInteger(durationInFramesOverride) || durationInFramesOverride < 1) {
        throw new RangeError(`AlgoTrace durationInFrames must be an integer >= 1, got ${durationInFramesOverride}`);
      }
      this._requestedDurationInFrames = durationInFramesOverride;
    }
    const requestedFrames = durationInFramesOverride ?? this._requestedDurationInFrames;
    if (requestedFrames !== null && (!Number.isInteger(requestedFrames) || requestedFrames < 1)) {
      throw new RangeError(`AlgoTrace durationInFrames must be an integer >= 1, got ${requestedFrames}`);
    }

    if (this.category === 'sort') {
      return this._bakeSort(requestedFrames);
    }
    if (this.category === 'graph') {
      return this._bakeGraph(requestedFrames);
    }
    return this._bakeBinaryHeap(requestedFrames);
  }

  _buildFrameSchedule(stepCount, requestedFrames) {
    const minFrames = Math.max(2, stepCount * this.framesPerStep);
    const totalFrames = requestedFrames ?? minFrames;
    const stepAtFrame = new Int32Array(totalFrames);
    const stepStartFrames = new Array(stepCount);

    for (let f = 0; f < totalFrames; f++) {
      const s = stepCount <= 1
        ? 0
        : Math.min(stepCount - 1, Math.floor((f * stepCount) / totalFrames));
      stepAtFrame[f] = s;
    }
    stepAtFrame[totalFrames - 1] = stepCount - 1;

    if (totalFrames >= stepCount) {
      let cursor = 0;
      for (let s = 0; s < stepCount; s++) {
        while (cursor < totalFrames - 1 && stepAtFrame[cursor] < s) {
          cursor++;
        }
        stepStartFrames[s] = cursor;
      }
    } else {
      for (let s = 0; s < stepCount; s++) {
        stepStartFrames[s] = stepCount <= 1
          ? 0
          : Math.round((s / (stepCount - 1)) * (totalFrames - 1));
      }
    }
    return { totalFrames, stepAtFrame, stepStartFrames };
  }

  _bakeSort(requestedFrames) {
    const initValues = validateSortValues(this._opts, this.seed);
    const steps = generateSortSteps(this.algorithm, initValues);
    const n = initValues.length;
    const { valueToRank, uniqueCount, minVal, maxVal } = computeValueRanks(initValues);
    const valSpan = Math.max(1e-6, maxVal - minVal);

    const { totalFrames, stepAtFrame, stepStartFrames } = this._buildFrameSchedule(steps.length, requestedFrames);
    const stride = 3; // value, x, height
    const metaStride = 2; // role, sorted
    const data = new Float32Array(totalFrames * n * stride);
    const metaData = new Int32Array(totalFrames * n * metaStride);

    const padX = 72;
    const plotW = Math.max(120, this.width - padX * 2);
    const plotH = Math.max(100, this.height - 130);
    const slotW = plotW / n;
    const baseY = this.height * 0.5 - 48;

    this._sortBounds = { plotW, plotH, slotW, baseY, minVal, maxVal, valSpan };
    this._entityIds = Array.from({ length: n }, (_, i) => String(i));
    this._entityIndexById = new Map(this._entityIds.map((id, i) => [id, i]));

    for (let f = 0; f < totalFrames; f++) {
      const sIdx = stepAtFrame[f];
      const step = steps[sIdx];

      // Compute fractional progress inside swap step for smooth horizontal exchange
      let swapAlpha = 1;
      if (step.type === 'swap' && sIdx > 0) {
        const sStart = stepStartFrames[sIdx];
        const sNext = sIdx + 1 < steps.length ? stepStartFrames[sIdx + 1] : totalFrames;
        const span = Math.max(1, sNext - sStart);
        swapAlpha = span <= 1 ? 1 : clamp((f - sStart) / (span - 1), 0, 1);
      }

      for (let i = 0; i < n; i++) {
        const val = step.array[i];
        const normH = ((val - minVal) / valSpan) * 0.82 + 0.18;
        const barH = normH * plotH;
        let xCenter = -plotW * 0.5 + (i + 0.5) * slotW;

        if (step.type === 'swap' && swapAlpha < 1 && (i === step.swapFrom || i === step.swapTo)) {
          const other = i === step.swapFrom ? step.swapTo : step.swapFrom;
          const xOther = -plotW * 0.5 + (other + 0.5) * slotW;
          xCenter = lerp(xOther, xCenter, swapAlpha);
        }

        const dOff = (f * n + i) * stride;
        data[dOff + 0] = val;
        data[dOff + 1] = normZero(xCenter);
        data[dOff + 2] = barH;

        let role = SORT_ROLE.IDLE;
        if (step.sortedMask[i]) role = SORT_ROLE.SORTED;
        if (i === step.pivotIdx) role = SORT_ROLE.PIVOT;
        if (step.type === 'compare' && (i === step.activeA || i === step.activeB)) role = SORT_ROLE.COMPARE;
        if (step.type === 'swap' && (i === step.activeA || i === step.activeB)) role = SORT_ROLE.SWAP;
        if (step.type === 'write' && (i === step.activeA || i === step.activeB)) role = SORT_ROLE.WRITE;
        if (step.type === 'sorted') role = SORT_ROLE.SORTED;

        const mOff = (f * n + i) * metaStride;
        metaData[mOff + 0] = role;
        metaData[mOff + 1] = step.sortedMask[i];
      }
    }

    const events = [];
    for (let s = 0; s < steps.length; s++) {
      const step = steps[s];
      const frame = stepStartFrames[s];
      if (step.type === 'init') continue;

      const idx = step.activeA >= 0 ? step.activeA : 0;
      const val = step.movedValue ?? step.array[idx] ?? minVal;
      const normVal = clamp((val - minVal) / valSpan, 0, 1);
      const rank = valueToRank.get(val) ?? Math.round(normVal * Math.max(1, uniqueCount - 1));
      const barX = -plotW * 0.5 + (idx + 0.5) * slotW;

      if (step.type === 'swap' || step.type === 'write') {
        events.push({
          type: 'swap',
          frame,
          x: barX,
          y: 0,
          magnitude: 0.45 + 0.45 * normVal,
          value: normVal,
          pitchStep: rank,
          rank,
          entityA: step.activeA,
          entityB: step.activeB,
          step: s,
        });
      } else if (step.type === 'compare') {
        events.push({
          type: 'visit',
          frame,
          x: barX,
          y: 0,
          magnitude: 0.25 + 0.35 * normVal,
          value: normVal,
          pitchStep: rank,
          rank,
          entityA: step.activeA,
          entityB: step.activeB,
          step: s,
        });
      } else if (step.type === 'pivot') {
        events.push({
          type: 'pivot',
          frame,
          x: barX,
          y: 0,
          magnitude: 0.65,
          value: normVal,
          pitchStep: rank,
          rank,
          entityId: step.pivotIdx,
          step: s,
        });
      } else if (step.type === 'sorted') {
        events.push({
          type: 'converge',
          frame,
          x: 0,
          y: 0,
          magnitude: 0.9,
          value: 1,
          pitchStep: Math.max(0, uniqueCount - 1),
          step: s,
        });
      }
    }

    this._steps = steps;
    this._stepFrameMap = stepAtFrame;
    this.durationInFrames = totalFrames;
    this._trace = new SimTrace({
      fps: this.fps,
      durationInFrames: totalFrames,
      entityCount: n,
      channels: ['value', 'x', 'height'],
      discreteChannels: ['value'],
      data,
      metaData,
      metaStride,
      events,
      seed: this.seed,
    });
    return this._trace;
  }

  _bakeGraph(requestedFrames) {
    const graph = buildGraphModel(this._opts, this.seed, this.width, this.height - 80);
    const { steps, path, pathIds } = generateGraphSteps(
      this.algorithm,
      graph,
      Boolean(this._opts.allowUnreachable),
    );

    const V = graph.nodes.length;
    const { totalFrames, stepAtFrame, stepStartFrames } = this._buildFrameSchedule(steps.length, requestedFrames);
    const stride = 5; // x, y, gCost, fCost, state
    const metaStride = 2; // state, parentIdx
    const data = new Float32Array(totalFrames * V * stride);
    const metaData = new Int32Array(totalFrames * V * metaStride);

    this._graph = graph;
    this._graphPath = path;
    this._graphPathIds = pathIds;
    this._entityIds = graph.nodes.map((n) => n.id);
    this._entityIndexById = graph.idToIdx;

    for (let f = 0; f < totalFrames; f++) {
      const step = steps[stepAtFrame[f]];
      for (let i = 0; i < V; i++) {
        const node = graph.nodes[i];
        const gVal = Number.isFinite(step.gCost[i]) ? step.gCost[i] : -1;
        const fVal = Number.isFinite(step.fCost[i]) ? step.fCost[i] : -1;
        const dOff = (f * V + i) * stride;
        data[dOff + 0] = node.x;
        data[dOff + 1] = node.y;
        data[dOff + 2] = gVal;
        data[dOff + 3] = fVal;
        data[dOff + 4] = step.states[i];

        const mOff = (f * V + i) * metaStride;
        metaData[mOff + 0] = step.states[i];
        metaData[mOff + 1] = step.parent[i];
      }
    }

    const events = [];
    for (let s = 0; s < steps.length; s++) {
      const step = steps[s];
      const frame = stepStartFrames[s];
      if (step.type === 'init') continue;
      const curIdx = step.currentIdx >= 0 ? step.currentIdx : graph.startIdx;
      const curNode = graph.nodes[curIdx];
      const pitchStep = curIdx % 10;

      if (step.type === 'visit') {
        events.push({
          type: 'visit',
          frame,
          x: curNode.x,
          y: curNode.y,
          magnitude: 0.45,
          pitchStep,
          entityId: curIdx,
          step: s,
        });
      } else if (step.type === 'relax') {
        const edge = step.relaxedEdge;
        const toNode = edge ? graph.nodes[edge.to] : curNode;
        events.push({
          type: 'pivot',
          frame,
          x: toNode.x,
          y: toNode.y,
          magnitude: 0.6,
          pitchStep: (edge ? edge.to : curIdx) % 10,
          entityA: edge?.from ?? curIdx,
          entityB: edge?.to ?? curIdx,
          step: s,
        });
      } else if (step.type === 'converge') {
        events.push({
          type: 'converge',
          frame,
          x: curNode.x,
          y: curNode.y,
          magnitude: 0.95,
          pitchStep: 9,
          entityId: curIdx,
          step: s,
        });
      }
    }

    this._steps = steps;
    this._stepFrameMap = stepAtFrame;
    this.durationInFrames = totalFrames;
    this._trace = new SimTrace({
      fps: this.fps,
      durationInFrames: totalFrames,
      entityCount: V,
      channels: ['x', 'y', 'gCost', 'fCost', 'state'],
      discreteChannels: ['state'],
      data,
      metaData,
      metaStride,
      events,
      seed: this.seed,
    });
    return this._trace;
  }

  _bakeBinaryHeap(requestedFrames) {
    const { steps, maxSize, heapType } = generateBinaryHeapSteps(this._opts, this.seed);
    this._heapType = heapType;
    this._maxHeapSize = maxSize;

    const { totalFrames, stepAtFrame, stepStartFrames } = this._buildFrameSchedule(steps.length, requestedFrames);
    const E = Math.max(1, maxSize);
    const stride = 4; // value, x, y, present
    const metaStride = 2; // role, present
    const data = new Float32Array(totalFrames * E * stride);
    const metaData = new Int32Array(totalFrames * E * metaStride);

    const treeTopY = -this.height * 0.5 + 88;
    const treeH = Math.max(120, this.height * 0.56);
    const maxDepth = Math.max(1, Math.floor(Math.log2(E)) + 1);
    const levelDy = treeH / Math.max(1, maxDepth);

    const nodeTreePos = (idx) => {
      const level = Math.floor(Math.log2(idx + 1));
      const levelCount = 1 << level;
      const offsetInLevel = idx - (levelCount - 1);
      const spanW = this.width - 140;
      const x = ((offsetInLevel + 0.5) / levelCount - 0.5) * spanW;
      const y = treeTopY + level * levelDy;
      return { x: normZero(x), y: normZero(y) };
    };

    this._entityIds = Array.from({ length: E }, (_, i) => String(i));
    this._entityIndexById = new Map(this._entityIds.map((id, i) => [id, i]));

    let minVal = Infinity;
    let maxVal = -Infinity;
    for (const s of steps) {
      for (const v of s.heap) {
        if (v < minVal) minVal = v;
        if (v > maxVal) maxVal = v;
      }
    }
    if (!Number.isFinite(minVal)) {
      minVal = 0;
      maxVal = 1;
    }
    const valSpan = Math.max(1e-6, maxVal - minVal);

    for (let f = 0; f < totalFrames; f++) {
      const sIdx = stepAtFrame[f];
      const step = steps[sIdx];
      let swapAlpha = 1;
      if (step.type === 'swap' && sIdx > 0) {
        const sStart = stepStartFrames[sIdx];
        const sNext = sIdx + 1 < steps.length ? stepStartFrames[sIdx + 1] : totalFrames;
        const span = Math.max(1, sNext - sStart);
        swapAlpha = span <= 1 ? 1 : clamp((f - sStart) / (span - 1), 0, 1);
      }

      for (let i = 0; i < E; i++) {
        const present = i < step.heap.length ? 1 : 0;
        let pos = nodeTreePos(i);
        if (present && step.type === 'swap' && swapAlpha < 1 && (i === step.activeA || i === step.activeB)) {
          const other = i === step.activeA ? step.activeB : step.activeA;
          if (other >= 0 && other < step.heap.length) {
            const pOther = nodeTreePos(other);
            pos = {
              x: lerp(pOther.x, pos.x, swapAlpha),
              y: lerp(pOther.y, pos.y, swapAlpha),
            };
          }
        }

        const dOff = (f * E + i) * stride;
        data[dOff + 0] = present ? step.heap[i] : 0;
        data[dOff + 1] = pos.x;
        data[dOff + 2] = pos.y;
        data[dOff + 3] = present;

        let role = HEAP_ROLE.IDLE;
        if (i === step.pivotIdx) role = HEAP_ROLE.PIVOT;
        if (step.type === 'compare' && (i === step.activeA || i === step.activeB)) role = HEAP_ROLE.COMPARE;
        if (step.type === 'swap' && (i === step.activeA || i === step.activeB)) role = HEAP_ROLE.SWAP;
        if (step.type === 'extract' && i === 0) role = HEAP_ROLE.EXTRACT;

        const mOff = (f * E + i) * metaStride;
        metaData[mOff + 0] = role;
        metaData[mOff + 1] = present;
      }
    }

    const events = [];
    for (let s = 0; s < steps.length; s++) {
      const step = steps[s];
      const frame = stepStartFrames[s];
      if (step.type === 'init') continue;
      const idx = step.activeA >= 0 ? step.activeA : 0;
      const val = step.heap[idx] ?? minVal;
      const normVal = clamp((val - minVal) / valSpan, 0, 1);
      const pitchStep = Math.round(normVal * 9);
      const pos = nodeTreePos(idx);

      if (step.type === 'swap') {
        events.push({
          type: 'swap',
          frame,
          x: pos.x,
          y: pos.y,
          magnitude: 0.5 + 0.4 * normVal,
          value: normVal,
          pitchStep,
          entityA: step.activeA,
          entityB: step.activeB,
          step: s,
        });
      } else if (step.type === 'compare') {
        events.push({
          type: 'visit',
          frame,
          x: pos.x,
          y: pos.y,
          magnitude: 0.3 + 0.3 * normVal,
          value: normVal,
          pitchStep,
          entityA: step.activeA,
          entityB: step.activeB,
          step: s,
        });
      } else if (step.type === 'insert' || step.type === 'extract') {
        events.push({
          type: 'pivot',
          frame,
          x: pos.x,
          y: pos.y,
          magnitude: 0.7,
          value: normVal,
          pitchStep,
          entityId: idx,
          step: s,
        });
      } else if (step.type === 'settled') {
        events.push({
          type: 'converge',
          frame,
          x: 0,
          y: 0,
          magnitude: 0.9,
          value: 1,
          pitchStep: 9,
          step: s,
        });
      }
    }

    this._steps = steps;
    this._stepFrameMap = stepAtFrame;
    this.durationInFrames = totalFrames;
    this._trace = new SimTrace({
      fps: this.fps,
      durationInFrames: totalFrames,
      entityCount: E,
      channels: ['value', 'x', 'y', 'present'],
      discreteChannels: ['value', 'present'],
      data,
      metaData,
      metaStride,
      events,
      seed: this.seed,
    });
    return this._trace;
  }

  _clampTraceFrame(frame) {
    if (typeof frame !== 'number' || !Number.isFinite(frame)) {
      throw new RangeError(`AlgoTrace frame must be a finite number, got ${frame}`);
    }
    if (!this._trace) {
      throw new RangeError('AlgoTrace has not been baked yet');
    }
    return clamp(Math.round(frame), 0, this._trace.frameCount - 1);
  }

  getStepAtFrame(frame = 0) {
    const f = this._clampTraceFrame(frame);
    const stepIndex = this._stepFrameMap[f];
    const step = this._steps[stepIndex];
    const base = {
      frame: f,
      stepIndex,
      totalSteps: this._steps.length,
      algorithm: this.algorithm,
      category: this.category,
      type: step.type,
    };

    if (this.category === 'sort') {
      return {
        ...base,
        array: step.array.slice(),
        activeA: step.activeA,
        activeB: step.activeB,
        pivotIdx: step.pivotIdx,
        sortedMask: step.sortedMask.slice(),
        comparisons: step.comparisons,
        swaps: step.swaps,
      };
    }

    if (this.category === 'graph') {
      return {
        ...base,
        currentIdx: step.currentIdx,
        currentId: step.currentIdx >= 0 ? this._graph.nodes[step.currentIdx].id : null,
        frontier: step.frontier.slice(),
        states: step.states.slice(),
        parent: step.parent.slice(),
        gCost: step.gCost.slice(),
        fCost: step.fCost.slice(),
        relaxedEdge: step.relaxedEdge ? { ...step.relaxedEdge } : null,
        path: step.path.slice(),
        pathIds: step.path.map((idx) => this._graph.nodes[idx].id),
      };
    }

    return {
      ...base,
      heap: step.heap.slice(),
      heapType: step.heapType,
      extracted: step.extracted.slice(),
      activeA: step.activeA,
      activeB: step.activeB,
      pivotIdx: step.pivotIdx,
      opLabel: step.opLabel,
      invariantValid: verifyHeapInvariant(step.heap, step.heapType),
    };
  }

  getEntityWorldPosition(id, frame = 0) {
    const f = this._clampTraceFrame(frame);
    let idx = -1;
    if (typeof id === 'number') {
      if (!Number.isInteger(id) || id < 0 || id >= this._trace.entityCount) {
        throw new RangeError(`AlgoTrace entity index ${id} out of range [0, ${this._trace.entityCount - 1}]`);
      }
      idx = id;
    } else if (typeof id === 'string') {
      const key = nfc(id).trim();
      if (this._entityIndexById.has(key)) {
        idx = this._entityIndexById.get(key);
      } else {
        const asInt = Number(key);
        if (Number.isInteger(asInt) && asInt >= 0 && asInt < this._trace.entityCount) {
          idx = asInt;
        }
      }
    } else {
      throw new TypeError(`AlgoTrace.getEntityWorldPosition id must be string or integer, got ${typeof id}`);
    }

    if (idx < 0 || idx >= this._trace.entityCount) {
      throw new RangeError(`AlgoTrace unknown entity id "${id}"`);
    }

    const readout = this._trace.sampleAtFrame(f, { view: true });
    let lx = 0;
    let ly = 0;
    if (this.category === 'sort') {
      lx = readout.get(idx, 'x');
      ly = this._sortBounds.baseY - readout.get(idx, 'height') * 0.5;
    } else {
      lx = readout.get(idx, 'x');
      ly = readout.get(idx, 'y');
    }
    return transformPoint(this.getWorldMatrix(), lx, ly);
  }

  getLocalBounds() {
    return {
      x: normZero(-this.width * 0.5),
      y: normZero(-this.height * 0.5),
      width: this.width,
      height: this.height,
    };
  }

  getAuditSubBounds(frame = 0) {
    const f = this._clampTraceFrame(frame);
    const mat = this.getWorldMatrix();
    const toBox = (id, label, lx, ly, lw, lh) => {
      const localBounds = { x: normZero(lx), y: normZero(ly), width: lw, height: lh };
      const p1 = transformPoint(mat, lx, ly);
      const p2 = transformPoint(mat, lx + lw, ly);
      const p3 = transformPoint(mat, lx + lw, ly + lh);
      const p4 = transformPoint(mat, lx, ly + lh);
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
      return {
        id: nfc(id),
        label: nfc(label),
        x: worldBounds.x,
        y: worldBounds.y,
        width: worldBounds.width,
        height: worldBounds.height,
        bounds: localBounds,
        localBounds,
        worldBounds,
      };
    };

    const readout = this._trace.sampleAtFrame(f, { view: true });
    const out = [];

    if (this.category === 'sort') {
      const n = this._trace.entityCount;
      const barW = Math.max(6, this._sortBounds.slotW * 0.72);
      for (let i = 0; i < n; i++) {
        const cx = readout.get(i, 'x');
        const h = readout.get(i, 'height');
        out.push(toBox(`bar_${i}`, String(readout.get(i, 'value')), cx - barW * 0.5, this._sortBounds.baseY - h, barW, h));
      }
      return out;
    }

    if (this.category === 'graph') {
      const r = this._graph.isGrid ? 16 : 20;
      for (let i = 0; i < this._graph.nodes.length; i++) {
        const gn = this._graph.nodes[i];
        if (gn.isWall) continue;
        out.push(toBox(`node_${gn.id}`, gn.label, gn.x - r, gn.y - r, r * 2, r * 2));
      }
      return out;
    }

    const step = this._steps[this._stepFrameMap[f]];
    const r = 20;
    for (let i = 0; i < step.heap.length; i++) {
      const cx = readout.get(i, 'x');
      const cy = readout.get(i, 'y');
      out.push(toBox(`heap_${i}`, String(step.heap[i]), cx - r, cy - r, r * 2, r * 2));
    }
    return out;
  }

  bindSfx(target, opts = {}) {
    if (!this._trace) {
      throw new RangeError('AlgoTrace must be baked before calling bindSfx');
    }
    const mergedOpts = {
      pitchMode: 'pentatonic',
      minIntervalSec: 0.04,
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

    // Support audio bridge ({ addSfx() }) and direct AudioEventGraph ({ sfxEvents: [] })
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
            seed: deriveSeed(mergedOpts.seed ?? 1337, `ev_${target.sfxEvents.length}`),
            label: cue.label,
          });
          return this;
        },
      };
      return this._trace.bindSfx(graphAdapter, mergedOpts);
    }

    throw new TypeError('AlgoTrace.bindSfx requires a Timeline instance (.sfx()), audio bridge (.addSfx()), or AudioEventGraph ({ sfxEvents })');
  }

  draw(ctx, t = 0, _stage = null) {
    if (!this._trace || !ctx) return;
    const tSafe = Number.isFinite(t) ? t : 0;
    const readout = this._trace.sampleAtTime(tSafe, { view: true });
    const f = readout.frame;
    const step = this._steps[this._stepFrameMap[f]];

    const halfW = this.width * 0.5;
    const halfH = this.height * 0.5;

    // Obsidian container surface
    ctx.save();
    ctx.fillStyle = PALETTE.bgElevated;
    ctx.strokeStyle = PALETTE.inkFaint;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(-halfW, -halfH, this.width, this.height, 10);
    ctx.fill();
    ctx.stroke();

    // Header title
    const monoFont = resolveFontFamily(this.fontFamily, TYPOGRAPHY.mono);
    ctx.fillStyle = PALETTE.inkPure;
    ctx.font = `600 18px ${monoFont}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(nfc(this.title), -halfW + 28, -halfH + 28);

    if (this.category === 'sort') {
      this._drawSort(ctx, readout, step, halfW, halfH, monoFont);
    } else if (this.category === 'graph') {
      this._drawGraph(ctx, readout, step, halfW, halfH, monoFont);
    } else {
      this._drawBinaryHeap(ctx, readout, step, halfW, halfH, monoFont);
    }

    ctx.restore();
  }

  _drawSort(ctx, readout, step, halfW, halfH, monoFont) {
    const n = this._trace.entityCount;
    const barW = Math.max(6, this._sortBounds.slotW * 0.72);
    const baseY = this._sortBounds.baseY;

    // Baseline
    ctx.strokeStyle = PALETTE.inkFaint;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(-halfW + 48, baseY);
    ctx.lineTo(halfW - 48, baseY);
    ctx.stroke();

    for (let i = 0; i < n; i++) {
      const cx = readout.get(i, 'x');
      const h = readout.get(i, 'height');
      const val = Math.round(readout.get(i, 'value') * 100) / 100;
      const role = readout.metaValues ? readout.metaValues[i * 2] : SORT_ROLE.IDLE;

      let fill = PALETTE.inkDim;
      let stroke = PALETTE.inkMuted;
      if (role === SORT_ROLE.SORTED) {
        fill = PALETTE.inkMuted;
        stroke = PALETTE.inkPure;
      } else if (role === SORT_ROLE.COMPARE) {
        fill = this.secondaryColor;
        stroke = PALETTE.inkPure;
      } else if (role === SORT_ROLE.SWAP || role === SORT_ROLE.WRITE) {
        fill = this.accentColor;
        stroke = PALETTE.inkPure;
      } else if (role === SORT_ROLE.PIVOT) {
        fill = PALETTE.inkPure;
        stroke = this.accentColor;
      }

      ctx.fillStyle = fill;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(cx - barW * 0.5, baseY - h, barW, h, 4);
      ctx.fill();
      ctx.stroke();

      if (n <= 24) {
        ctx.fillStyle = PALETTE.ink;
        ctx.font = `500 13px ${monoFont}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(String(val), cx, baseY + 8);
      }
    }

    if (this.showTelemetry) {
      ctx.fillStyle = PALETTE.inkMuted;
      ctx.font = `500 14px ${monoFont}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        nfc(`Bước: ${step.type}  So sánh: ${step.comparisons}  Hoán đổi: ${step.swaps}`),
        halfW - 28,
        -halfH + 28,
      );
    }
  }

  _drawGraph(ctx, readout, step, halfW, halfH, monoFont) {
    const graph = this._graph;

    // Edges
    for (const e of graph.edges) {
      const u = graph.nodes[e.from];
      const v = graph.nodes[e.to];
      const isRelaxed = step.relaxedEdge
        && ((step.relaxedEdge.from === e.from && step.relaxedEdge.to === e.to)
          || (!e.directed && step.relaxedEdge.from === e.to && step.relaxedEdge.to === e.from));

      let isOnPath = false;
      if (step.path.length > 1) {
        for (let p = 1; p < step.path.length; p++) {
          const a = step.path[p - 1];
          const b = step.path[p];
          if ((a === e.from && b === e.to) || (!e.directed && a === e.to && b === e.from)) {
            isOnPath = true;
            break;
          }
        }
      }

      ctx.strokeStyle = isOnPath
        ? this.accentColor
        : isRelaxed
          ? this.secondaryColor
          : PALETTE.inkFaint;
      ctx.lineWidth = isOnPath ? 4 : isRelaxed ? 2.5 : 1.5;
      ctx.beginPath();
      ctx.moveTo(u.x, u.y);
      ctx.lineTo(v.x, v.y);
      ctx.stroke();
    }

    // Nodes
    const r = graph.isGrid ? 16 : 20;
    for (let i = 0; i < graph.nodes.length; i++) {
      const gn = graph.nodes[i];
      if (gn.isWall) {
        ctx.fillStyle = PALETTE.bgSubtle;
        ctx.strokeStyle = PALETTE.inkFaint;
        ctx.lineWidth = 1;
        ctx.fillRect(gn.x - r, gn.y - r, r * 2, r * 2);
        ctx.strokeRect(gn.x - r, gn.y - r, r * 2, r * 2);
        continue;
      }

      const state = step.states[i];
      let fill = PALETTE.bgSubtle;
      let stroke = PALETTE.inkDim;
      if (state === GRAPH_STATE.FRONTIER) {
        fill = PALETTE.bgElevated;
        stroke = this.secondaryColor;
      } else if (state === GRAPH_STATE.VISITED) {
        fill = PALETTE.inkFaint;
        stroke = PALETTE.inkMuted;
      } else if (state === GRAPH_STATE.CURRENT) {
        fill = this.secondaryColor;
        stroke = PALETTE.inkPure;
      } else if (state === GRAPH_STATE.PATH) {
        fill = this.accentColor;
        stroke = PALETTE.inkPure;
      }

      ctx.fillStyle = fill;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = (i === graph.startIdx || i === graph.goalIdx) ? 3 : 1.75;
      ctx.beginPath();
      ctx.arc(gn.x, gn.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = state === GRAPH_STATE.PATH || state === GRAPH_STATE.CURRENT ? PALETTE.bg : PALETTE.inkPure;
      ctx.font = `600 12px ${monoFont}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(gn.label, gn.x, gn.y);
    }

    if (this.showTelemetry) {
      const visitedCount = step.states.filter((s) => s === GRAPH_STATE.VISITED || s === GRAPH_STATE.PATH).length;
      const relaxInfo = step.relaxedEdge
        ? `  Relax ${graph.nodes[step.relaxedEdge.from].id}->${graph.nodes[step.relaxedEdge.to].id}`
        : '';
      ctx.fillStyle = PALETTE.inkMuted;
      ctx.font = `500 14px ${monoFont}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        nfc(`Đã duyệt: ${visitedCount}/${graph.nodes.length}  Đường đi: ${step.path.length}${relaxInfo}`),
        halfW - 28,
        -halfH + 28,
      );
    }
  }

  _drawBinaryHeap(ctx, readout, step, halfW, halfH, monoFont) {
    const count = step.heap.length;

    // Tree edges
    for (let i = 1; i < count; i++) {
      const p = (i - 1) >> 1;
      ctx.strokeStyle = (i === step.activeA || i === step.activeB) && (p === step.activeA || p === step.activeB)
        ? this.accentColor
        : PALETTE.inkFaint;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(readout.get(p, 'x'), readout.get(p, 'y'));
      ctx.lineTo(readout.get(i, 'x'), readout.get(i, 'y'));
      ctx.stroke();
    }

    // Tree nodes
    const r = 20;
    for (let i = 0; i < count; i++) {
      const cx = readout.get(i, 'x');
      const cy = readout.get(i, 'y');
      const role = readout.metaValues ? readout.metaValues[i * 2] : HEAP_ROLE.IDLE;
      let fill = PALETTE.bgSubtle;
      let stroke = PALETTE.inkMuted;
      if (role === HEAP_ROLE.COMPARE) {
        fill = PALETTE.bgElevated;
        stroke = this.secondaryColor;
      } else if (role === HEAP_ROLE.SWAP || role === HEAP_ROLE.EXTRACT) {
        fill = this.accentColor;
        stroke = PALETTE.inkPure;
      } else if (role === HEAP_ROLE.PIVOT) {
        fill = PALETTE.inkFaint;
        stroke = PALETTE.inkPure;
      }

      ctx.fillStyle = fill;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = (role === HEAP_ROLE.SWAP || role === HEAP_ROLE.EXTRACT) ? PALETTE.bg : PALETTE.inkPure;
      ctx.font = `600 13px ${monoFont}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(step.heap[i]), cx, cy);
    }

    // Array dual view at bottom
    const cellW = Math.min(54, (this.width - 120) / Math.max(1, this._maxHeapSize));
    const cellH = 38;
    const arrY = halfH - 72;
    const startX = -((this._maxHeapSize * cellW) * 0.5);

    for (let i = 0; i < this._maxHeapSize; i++) {
      const x = startX + i * cellW;
      const active = i < count && (i === step.activeA || i === step.activeB);
      ctx.fillStyle = i < count ? (active ? this.accentColor : PALETTE.bgSubtle) : PALETTE.bg;
      ctx.strokeStyle = active ? PALETTE.inkPure : PALETTE.inkFaint;
      ctx.lineWidth = 1.5;
      ctx.fillRect(x, arrY, cellW, cellH);
      ctx.strokeRect(x, arrY, cellW, cellH);

      if (i < count) {
        ctx.fillStyle = active ? PALETTE.bg : PALETTE.inkPure;
        ctx.font = `600 13px ${monoFont}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(step.heap[i]), x + cellW * 0.5, arrY + cellH * 0.5);
      }

      ctx.fillStyle = PALETTE.inkMuted;
      ctx.font = `400 11px ${monoFont}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(String(i), x + cellW * 0.5, arrY + cellH + 4);
    }

    if (this.showTelemetry) {
      ctx.fillStyle = PALETTE.inkMuted;
      ctx.font = `500 14px ${monoFont}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(step.opLabel, halfW - 28, -halfH + 28);
    }
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const baseOpts = this._opts && typeof this._opts === 'object' ? deepClone(this._opts) : {};
    if (baseOpts) {
      delete baseOpts.id;
      delete baseOpts.stage;
      delete baseOpts.fallbackId;
    }
    const cloned = new AlgoTrace({
      ...baseOpts,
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
      algorithm: this.algorithm,
      fps: this.fps,
      seed: this.seed,
      width: this.width,
      height: this.height,
      framesPerStep: this.framesPerStep,
      title: this.title,
      accentColor: this.accentColor,
      secondaryColor: this.secondaryColor,
      fontFamily: this.fontFamily,
      showTelemetry: this.showTelemetry,
      ...(this._requestedDurationInFrames != null ? { durationInFrames: this._requestedDurationInFrames } : {}),
      autoBake: this._trace !== null,
    });
    return this._finalizeCopy(cloned, safeOpts);
  }
}

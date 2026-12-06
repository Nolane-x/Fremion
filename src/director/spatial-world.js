/**
 * Fremion AI Director v2 — Continuous 2D Spatial World, CameraJourney & Scene Codegen
 *
 * 100% browser-safe ESM:
 * - Zero top-level static `node:*` imports
 * - Zero non-deterministic RNG, wall-clock timers, or module-global counters
 * - Zero legacy serif fallback fonts
 * - Strict `.normalize('NFC')` on all strings, labels, IDs, and LaTeX
 */

import { PALETTE, LAYOUT } from '../core/palette.js';
import { clamp, lerp, resolveEasing, describeEasing } from '../core/easing.js';
import { deriveSeed } from '../core/prng.js';
import { Composition, TRANSITION_PRESETS } from '../core/composition.js';
import { excalidrawToSceneSpec } from '../bridge/excalidraw-codec.js';
import * as VisualAuditor from '../qa/visual-auditor.js';
import {
  DEFAULT_REPAIR_OPTIONS,
  validateDirectorBrief,
  repairSceneBlueprint,
} from './director-pipeline.js';

export const SPATIAL_LAYOUT_PRESETS = Object.freeze([
  'serpentine',
  'horizontal-strip',
  'grid',
  'spiral',
]);

export const DEFAULT_SPATIAL_OPTIONS = Object.freeze({
  layout: 'serpentine',
  zoneWidth: 1920,
  zoneHeight: 1080,
  gutterX: 640,
  gutterY: 420,
  columns: 3,
  transitionRatio: 0.28,
  minTransitionSec: 0.45,
  maxTransitionSec: 1.40,
  dwellDriftAmp: 5.0,
  dwellDriftSpeed: 0.42,
  ease: 'power3.inOut',
  panSfx: 'whoosh',
  pathArcRatio: 0.12,
  overviewZoomMin: 0.12,
  overviewZoomMax: 0.45,
  autoTransformMath: true,
  useTransitionSeries: false,
  includeOverviewOutro: true,
});

const SPATIAL_LAYOUT_SET = new Set(SPATIAL_LAYOUT_PRESETS);

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function nfc(val) {
  if (val === undefined || val === null) return '';
  return String(val).normalize('NFC');
}

function roundNum(val, decimals = 6) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** decimals;
  const r = Math.round(n * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

function deepNormalizeStrings(val) {
  if (typeof val === 'string') return val.normalize('NFC');
  if (Array.isArray(val)) return val.map(deepNormalizeStrings);
  if (isPlainObject(val)) {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) out[k] = deepNormalizeStrings(v);
    }
    return out;
  }
  return val;
}

function makeSeed(id) {
  return deriveSeed(1337, nfc(id)) & 0x7fffffff;
}

function wrapTextLines(text, maxCharsPerLine = 44, maxLines = 4) {
  const clean = nfc(text).replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const words = clean.split(' ');
  const lines = [];
  let current = '';

  for (const word of words) {
    if (!current) {
      current = word;
      continue;
    }
    if (current.length + 1 + word.length <= maxCharsPerLine) {
      current += ` ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);

  if (lines.length > maxLines) {
    const head = lines.slice(0, maxLines - 1);
    const tail = lines.slice(maxLines - 1).join(' ');
    const clipped = tail.length > maxCharsPerLine + 6
      ? `${tail.slice(0, maxCharsPerLine + 3).trimEnd()}...`
      : tail;
    return [...head, clipped].join('\n').normalize('NFC');
  }

  return lines.join('\n').normalize('NFC');
}

function extractSafeLatex(beat) {
  if (typeof beat?.latex === 'string' && beat.latex.trim().length > 0) {
    return nfc(beat.latex.trim());
  }
  const intent = nfc(beat?.visualIntent ?? '');
  const narration = nfc(beat?.narration ?? '');
  const combined = `${intent} ${narration}`;

  if (/\blim\b/i.test(combined) && /(?:Δs\/Δt|ds\/dt|0\/0|h\s*->\s*0)/i.test(combined)) {
    return 'v(t) = \\lim_{\\Delta t \\to 0} \\frac{\\Delta s}{\\Delta t}';
  }
  if (/f'\(x\)\s*=\s*0\/0/i.test(combined)) {
    return "f'(x) = \\frac{0}{0}";
  }
  if (/v\s*=\s*Δs\/Δt\s*=\s*0\/0/i.test(combined)) {
    return 'v = \\frac{\\Delta s}{\\Delta t} = \\frac{0}{0}';
  }
  if (/0\/0/.test(combined)) {
    return '\\frac{\\Delta s}{\\Delta t} \\longrightarrow \\frac{0}{0}';
  }
  if (/s\(t\)\s*=\s*t\^2/i.test(combined)) {
    return 's(t) = t^2, \\quad \\frac{s(t+\\Delta t)-s(t)}{\\Delta t}';
  }
  if (/y\s*=\s*x\^2/i.test(combined)) {
    return 'y = x^2, \\quad m_{\\mathrm{sec}} = \\frac{(x+h)^2 - x^2}{h}';
  }
  if (/f'\(x\)/.test(combined)) {
    return "f'(x) = \\lim_{h \\to 0} \\frac{f(x+h) - f(x)}{h}";
  }
  return null;
}

function tokenizeLatex(latex) {
  const clean = nfc(latex).trim();
  if (!clean) return [];
  const matches = clean.match(/\\[a-zA-Z]+|[A-Za-z0-9]+|[=+\-*/^_()<>.,!|]/g);
  return matches ? matches.map((tok) => tok.normalize('NFC')) : [];
}

function computeSharedLatexTokens(latexA, latexB) {
  const tokA = tokenizeLatex(latexA);
  const tokB = new Set(tokenizeLatex(latexB));
  const shared = [];
  const seen = new Set();
  for (const t of tokA) {
    if (tokB.has(t) && !seen.has(t)) {
      seen.add(t);
      shared.push(t);
    }
  }
  return shared;
}

function sanitizeId(raw, fallback = 'item') {
  const cleaned = nfc(raw).replace(/[^a-zA-Z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '');
  if (!cleaned) return fallback;
  return /^\d/.test(cleaned) ? `n_${cleaned}` : cleaned;
}

function boxesOverlapStrictly(a, b) {
  const aLeft = a.x - a.width * 0.5;
  const aRight = a.x + a.width * 0.5;
  const aTop = a.y - a.height * 0.5;
  const aBottom = a.y + a.height * 0.5;

  const bLeft = b.x - b.width * 0.5;
  const bRight = b.x + b.width * 0.5;
  const bTop = b.y - b.height * 0.5;
  const bBottom = b.y + b.height * 0.5;

  const overlapW = Math.min(aRight, bRight) - Math.max(aLeft, bLeft);
  const overlapH = Math.min(aBottom, bBottom) - Math.max(aTop, bTop);
  return overlapW > 1e-6 && overlapH > 1e-6;
}

function validateSpatialOptions(rawOpts = {}) {
  if (rawOpts !== undefined && rawOpts !== null && !isPlainObject(rawOpts)) {
    throw new TypeError(`SpatialWorld options must be an object, got ${Array.isArray(rawOpts) ? 'array' : typeof rawOpts}`);
  }
  const merged = { ...DEFAULT_SPATIAL_OPTIONS, ...(rawOpts ?? {}) };
  if (typeof merged.layout !== 'string' || !SPATIAL_LAYOUT_SET.has(merged.layout)) {
    throw new RangeError(
      `Invalid SpatialWorld layout "${merged.layout}". Expected one of: ${SPATIAL_LAYOUT_PRESETS.join(', ')}`,
    );
  }
  for (const key of ['zoneWidth', 'zoneHeight']) {
    if (typeof merged[key] !== 'number' || !Number.isFinite(merged[key]) || merged[key] <= 0) {
      throw new RangeError(`SpatialWorld ${key} must be a finite positive number, got ${merged[key]}`);
    }
  }
  for (const key of ['gutterX', 'gutterY', 'dwellDriftAmp', 'dwellDriftSpeed', 'minTransitionSec', 'maxTransitionSec']) {
    if (typeof merged[key] !== 'number' || !Number.isFinite(merged[key]) || merged[key] < 0) {
      throw new RangeError(`SpatialWorld ${key} must be a finite number >= 0, got ${merged[key]}`);
    }
  }
  if (!Number.isFinite(merged.columns) || merged.columns < 1) {
    throw new RangeError(`SpatialWorld columns must be >= 1, got ${merged.columns}`);
  }
  if (!Number.isFinite(merged.overviewZoomMin) || merged.overviewZoomMin <= 0.05 || merged.overviewZoomMin > 10) {
    throw new RangeError(`SpatialWorld overviewZoomMin must be in (0.05, 10], got ${merged.overviewZoomMin}`);
  }
  if (
    !Number.isFinite(merged.overviewZoomMax)
    || merged.overviewZoomMax < merged.overviewZoomMin
    || merged.overviewZoomMax > 10
  ) {
    throw new RangeError(`SpatialWorld overviewZoomMax must be in [overviewZoomMin, 10], got ${merged.overviewZoomMax}`);
  }
  resolveEasing(merged.ease);
  return merged;
}

/**
 * Continuous 2D Spatial World manager enforcing non-overlapping zones and overview framing.
 */
export class SpatialWorld {
  constructor(opts = {}) {
    const validOpts = validateSpatialOptions(opts);
    const safeRaw = opts && isPlainObject(opts) ? opts : {};
    this.id = typeof safeRaw.id === 'string' && safeRaw.id.trim()
      ? safeRaw.id.trim().normalize('NFC')
      : 'spatial_world';
    this.width = Number.isFinite(safeRaw.width) && safeRaw.width > 0 ? safeRaw.width : LAYOUT.width;
    this.height = Number.isFinite(safeRaw.height) && safeRaw.height > 0 ? safeRaw.height : LAYOUT.height;
    this.options = validOpts;
    this.zones = [];
    this._zonesById = new Map();
  }

  addZone(zoneSpec, opts = {}) {
    if (!isPlainObject(zoneSpec)) {
      throw new TypeError('SpatialWorld.addZone requires a non-null zone object');
    }
    const safeOpts = isPlainObject(opts) ? opts : {};

    let id;
    if (zoneSpec.id !== undefined) {
      if (typeof zoneSpec.id !== 'string' || zoneSpec.id.trim().length === 0) {
        throw new TypeError('SpatialWorld.addZone requires "id" to be a non-empty string when provided');
      }
      id = zoneSpec.id.trim().normalize('NFC');
    } else {
      id = `zone_${String(this.zones.length + 1).padStart(2, '0')}`;
    }

    if (this._zonesById.has(id)) {
      throw new RangeError(`SpatialWorld.addZone duplicate zone id "${id}"`);
    }

    const x = zoneSpec.x ?? 0;
    const y = zoneSpec.y ?? 0;
    const width = zoneSpec.width ?? this.options.zoneWidth;
    const height = zoneSpec.height ?? this.options.zoneHeight;
    const zoom = zoneSpec.zoom ?? 1.0;
    const padding = zoneSpec.padding ?? Math.max(LAYOUT.safeX, LAYOUT.rulerHeight, 140);

    if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
      throw new RangeError(`SpatialWorld.addZone coordinates (x, y) must be finite numbers, got (${x}, ${y})`);
    }
    if (
      typeof width !== 'number' || !Number.isFinite(width) || width <= 0
      || typeof height !== 'number' || !Number.isFinite(height) || height <= 0
    ) {
      throw new RangeError(
        `SpatialWorld.addZone dimensions (width, height) must be finite positive numbers, got (${width}, ${height})`,
      );
    }
    if (typeof zoom !== 'number' || !Number.isFinite(zoom) || zoom <= 0.05 || zoom > 10) {
      throw new RangeError(`SpatialWorld.addZone zoom must be in (0.05, 10], got ${zoom}`);
    }
    if (typeof padding !== 'number' || !Number.isFinite(padding) || padding < 0) {
      throw new RangeError(`SpatialWorld.addZone padding must be finite >= 0, got ${padding}`);
    }

    const candidate = {
      id,
      index: Number.isInteger(zoneSpec.index) ? zoneSpec.index : this.zones.length,
      label: typeof zoneSpec.label === 'string' && zoneSpec.label.trim()
        ? zoneSpec.label.trim().normalize('NFC')
        : id,
      chapterId: zoneSpec.chapterId != null ? nfc(zoneSpec.chapterId).trim() : null,
      beatIds: Array.isArray(zoneSpec.beatIds) ? zoneSpec.beatIds.map((b) => nfc(b).trim()).filter(Boolean) : [],
      x: roundNum(x, 4),
      y: roundNum(y, 4),
      width: roundNum(width, 4),
      height: roundNum(height, 4),
      zoom: roundNum(zoom, 6),
      padding: roundNum(padding, 4),
      accentColor: zoneSpec.accentColor != null ? nfc(zoneSpec.accentColor).trim() : null,
      latex: typeof zoneSpec.latex === 'string' && zoneSpec.latex.trim() ? zoneSpec.latex.trim().normalize('NFC') : null,
      transformFromZoneId: zoneSpec.transformFromZoneId != null ? nfc(zoneSpec.transformFromZoneId).trim() : null,
    };

    const allowOverlap = safeOpts.allowZoneOverlap === true || this.options.allowZoneOverlap === true;
    if (!allowOverlap) {
      for (const existing of this.zones) {
        if (boxesOverlapStrictly(candidate, existing)) {
          throw new RangeError(
            `SpatialWorld zone "${candidate.id}" overlaps existing zone "${existing.id}"`,
          );
        }
      }
    }

    this.zones.push(candidate);
    this._zonesById.set(id, candidate);
    return this;
  }

  getZone(id) {
    if (typeof id !== 'string') return null;
    return this._zonesById.get(id.trim().normalize('NFC')) ?? null;
  }

  listZones() {
    return this.zones.map((z) => ({ ...z, beatIds: [...z.beatIds] }));
  }

  autoPlaceZones(specs, opts = {}) {
    if (!Array.isArray(specs)) {
      throw new TypeError('SpatialWorld.autoPlaceZones requires an array of zone specs');
    }
    const cfg = validateSpatialOptions({ ...this.options, ...(isPlainObject(opts) ? opts : {}) });
    const count = specs.length;
    if (count === 0) return this;

    const dx = cfg.zoneWidth + cfg.gutterX;
    const dy = cfg.zoneHeight + cfg.gutterY;
    const maxCols = Math.max(1, Math.floor(cfg.columns));

    let positions = [];
    if (cfg.layout === 'horizontal-strip') {
      positions = specs.map((_, i) => ({
        x: (i - (count - 1) * 0.5) * dx,
        y: 0,
      }));
    } else if (cfg.layout === 'grid') {
      const cols = count <= 1 ? 1 : clamp(Math.ceil(Math.sqrt(count)), 2, Math.max(2, maxCols));
      const totalRows = Math.ceil(count / cols);
      positions = specs.map((_, i) => {
        const row = Math.floor(i / cols);
        const col = i % cols;
        return {
          x: (col - (cols - 1) * 0.5) * dx,
          y: (row - (totalRows - 1) * 0.5) * dy,
        };
      });
    } else if (cfg.layout === 'spiral') {
      const dirs = [
        [1, 0],
        [0, 1],
        [-1, 0],
        [0, -1],
      ];
      const gridCoords = [{ gx: 0, gy: 0 }];
      let gx = 0;
      let gy = 0;
      let stepLen = 1;
      let dirIdx = 0;
      while (gridCoords.length < count) {
        for (let rep = 0; rep < 2 && gridCoords.length < count; rep++) {
          const [vx, vy] = dirs[dirIdx % 4];
          for (let s = 0; s < stepLen && gridCoords.length < count; s++) {
            gx += vx;
            gy += vy;
            gridCoords.push({ gx, gy });
          }
          dirIdx++;
        }
        stepLen++;
      }
      let minGx = Infinity;
      let maxGx = -Infinity;
      let minGy = Infinity;
      let maxGy = -Infinity;
      for (const p of gridCoords) {
        if (p.gx < minGx) minGx = p.gx;
        if (p.gx > maxGx) maxGx = p.gx;
        if (p.gy < minGy) minGy = p.gy;
        if (p.gy > maxGy) maxGy = p.gy;
      }
      const offX = (minGx + maxGx) * 0.5;
      const offY = (minGy + maxGy) * 0.5;
      positions = gridCoords.map((p) => ({
        x: (p.gx - offX) * dx,
        y: (p.gy - offY) * dy,
      }));
    } else {
      // 'serpentine'
      const cols = count <= 1 ? 1 : clamp(Math.ceil(Math.sqrt(count)), 2, Math.max(2, maxCols));
      const totalRows = Math.ceil(count / cols);
      positions = specs.map((_, i) => {
        const row = Math.floor(i / cols);
        const colInRow = i % cols;
        const itemsInRow = Math.min(cols, count - row * cols);
        const x = row % 2 === 0
          ? (colInRow - (itemsInRow - 1) * 0.5) * dx
          : ((itemsInRow - 1) * 0.5 - colInRow) * dx;
        const y = (row - (totalRows - 1) * 0.5) * dy;
        return { x, y };
      });
    }

    for (let i = 0; i < count; i++) {
      const rawSpec = specs[i];
      const specObj = typeof rawSpec === 'string'
        ? { id: rawSpec, label: rawSpec }
        : (isPlainObject(rawSpec) ? rawSpec : null);
      if (!specObj) {
        throw new TypeError(`SpatialWorld.autoPlaceZones specs[${i}] must be a zone object or string`);
      }
      const pos = positions[i];
      this.addZone(
        {
          ...specObj,
          index: specObj.index ?? i,
          width: specObj.width ?? cfg.zoneWidth,
          height: specObj.height ?? cfg.zoneHeight,
          x: Number.isFinite(specObj.x) ? specObj.x : pos.x,
          y: Number.isFinite(specObj.y) ? specObj.y : pos.y,
        },
        opts,
      );
    }

    return this;
  }

  computeOverviewCamera(opts = {}) {
    const safeOpts = isPlainObject(opts) ? opts : {};
    const W = Number.isFinite(safeOpts.width) && safeOpts.width > 0 ? safeOpts.width : this.width;
    const H = Number.isFinite(safeOpts.height) && safeOpts.height > 0 ? safeOpts.height : this.height;
    const pad = Math.max(LAYOUT.safeX, LAYOUT.rulerHeight, Number.isFinite(safeOpts.padding) ? safeOpts.padding : 140);
    const padTop = Math.max(LAYOUT.safeY, Number.isFinite(safeOpts.padTop) ? safeOpts.padTop : pad);
    const padBot = Math.max(LAYOUT.rulerHeight, Number.isFinite(safeOpts.padBot) ? safeOpts.padBot : pad);
    const zoomMin = Number.isFinite(safeOpts.overviewZoomMin)
      ? safeOpts.overviewZoomMin
      : this.options.overviewZoomMin;
    const zoomMax = Number.isFinite(safeOpts.overviewZoomMax)
      ? safeOpts.overviewZoomMax
      : this.options.overviewZoomMax;

    if (this.zones.length === 0) {
      return {
        x: 0,
        y: 0,
        zoom: 1,
        padding: pad,
        bounds: {
          minX: -W * 0.5,
          maxX: W * 0.5,
          minY: -H * 0.5,
          maxY: H * 0.5,
          width: W,
          height: H,
        },
      };
    }

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const z of this.zones) {
      minX = Math.min(minX, z.x - z.width * 0.5);
      maxX = Math.max(maxX, z.x + z.width * 0.5);
      minY = Math.min(minY, z.y - z.height * 0.5);
      maxY = Math.max(maxY, z.y + z.height * 0.5);
    }

    const bw = Math.max(1, maxX - minX);
    const bh = Math.max(1, maxY - minY);
    const availW = Math.max(1, W - 2 * pad);
    const availH = Math.max(1, H - padTop - padBot);
    const rawZoom = Math.min(availW / bw, availH / bh);
    const zoom = clamp(rawZoom, zoomMin, zoomMax);

    return {
      x: roundNum((minX + maxX) * 0.5, 4),
      y: roundNum((minY + maxY) * 0.5, 4),
      zoom: roundNum(zoom, 6),
      padding: pad,
      bounds: {
        minX: roundNum(minX, 4),
        maxX: roundNum(maxX, 4),
        minY: roundNum(minY, 4),
        maxY: roundNum(maxY, 4),
        width: roundNum(bw, 4),
        height: roundNum(bh, 4),
      },
    };
  }

  toJSON() {
    return {
      id: this.id,
      width: this.width,
      height: this.height,
      options: { ...this.options },
      zones: this.listZones(),
      overviewCamera: this.computeOverviewCamera(),
    };
  }
}

/**
 * Deterministic CameraJourney with logarithmic zoom, Bezier pan arc, and dwell drift.
 */
export class CameraJourney {
  constructor(opts = {}) {
    if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
      throw new TypeError('CameraJourney options must be an object');
    }
    this.options = { ...DEFAULT_SPATIAL_OPTIONS, ...(opts ?? {}) };
    this.waypoints = [];
  }

  addWaypoint(wp) {
    if (!isPlainObject(wp)) {
      throw new TypeError('CameraJourney.addWaypoint requires a waypoint object');
    }
    const at = wp.at;
    const flightDuration = wp.flightDuration ?? 0;
    const dwellDuration = wp.dwellDuration ?? 0;
    const x = wp.x ?? 0;
    const y = wp.y ?? 0;
    const zoom = wp.zoom ?? 1;
    const rotation = wp.rotation ?? 0;
    const pathArc = wp.pathArc ?? 0;
    const driftAmp = wp.driftAmp ?? this.options.dwellDriftAmp ?? 5.0;
    const driftSpeed = wp.driftSpeed ?? this.options.dwellDriftSpeed ?? 0.42;
    const dwellZoomDelta = wp.dwellZoomDelta ?? 0;
    const easeSpec = wp.ease ?? this.options.ease ?? 'power3.inOut';

    if (typeof at !== 'number' || !Number.isFinite(at) || at < 0) {
      throw new RangeError(`CameraJourney waypoint "at" must be a finite number >= 0, got ${at}`);
    }
    if (typeof flightDuration !== 'number' || !Number.isFinite(flightDuration) || flightDuration < 0) {
      throw new RangeError(`CameraJourney waypoint "flightDuration" must be >= 0, got ${flightDuration}`);
    }
    if (typeof dwellDuration !== 'number' || !Number.isFinite(dwellDuration) || dwellDuration < 0) {
      throw new RangeError(`CameraJourney waypoint "dwellDuration" must be >= 0, got ${dwellDuration}`);
    }
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(rotation)) {
      throw new RangeError(`CameraJourney waypoint coordinates/rotation must be finite, got (${x}, ${y}, ${rotation})`);
    }
    if (typeof zoom !== 'number' || !Number.isFinite(zoom) || zoom <= 0.05 || zoom > 10) {
      throw new RangeError(`CameraJourney waypoint zoom must be in (0.05, 10], got ${zoom}`);
    }
    if (!Number.isFinite(pathArc) || !Number.isFinite(dwellZoomDelta)) {
      throw new RangeError('CameraJourney waypoint pathArc and dwellZoomDelta must be finite');
    }
    if (!Number.isFinite(driftAmp) || driftAmp < 0 || !Number.isFinite(driftSpeed) || driftSpeed < 0) {
      throw new RangeError('CameraJourney waypoint driftAmp and driftSpeed must be finite >= 0');
    }

    const easeFn = resolveEasing(easeSpec);
    const described = describeEasing(easeFn, typeof easeSpec === 'string' ? easeSpec : null);

    if (this.waypoints.length > 0) {
      const prev = this.waypoints[this.waypoints.length - 1];
      if (at < prev.at - 1e-9) {
        throw new RangeError(
          `CameraJourney waypoint "${wp.id ?? this.waypoints.length}" timestamp ${at}s precedes previous waypoint ${prev.at}s`,
        );
      }
      if (prev.flightDuration > 0 && at < prev.at + prev.flightDuration - 1e-9) {
        throw new RangeError(
          `CameraJourney waypoint "${wp.id ?? this.waypoints.length}" at ${at}s overlaps previous flight ending at ${(prev.at + prev.flightDuration).toFixed(3)}s`,
        );
      }
    }

    const id = typeof wp.id === 'string' && wp.id.trim()
      ? wp.id.trim().normalize('NFC')
      : `wp_${String(this.waypoints.length + 1).padStart(2, '0')}`;

    const normalizedWp = {
      id,
      zoneId: wp.zoneId != null ? nfc(wp.zoneId).trim() : null,
      at: roundNum(at, 6),
      flightDuration: roundNum(flightDuration, 6),
      dwellDuration: roundNum(dwellDuration, 6),
      x: roundNum(x, 4),
      y: roundNum(y, 4),
      zoom: roundNum(zoom, 6),
      rotation: roundNum(rotation, 6),
      ease: typeof easeSpec === 'string' ? easeSpec.normalize('NFC') : described.name,
      pathArc: roundNum(pathArc, 4),
      driftAmp: roundNum(driftAmp, 4),
      driftSpeed: roundNum(driftSpeed, 4),
      dwellZoomDelta: roundNum(dwellZoomDelta, 6),
      sfx: wp.sfx ? deepNormalizeStrings(wp.sfx) : null,
    };

    Object.defineProperty(normalizedWp, '_easeFn', {
      value: easeFn,
      enumerable: false,
      configurable: false,
      writable: false,
    });

    this.waypoints.push(normalizedWp);
    return this;
  }

  fromSpatialWorld(world, briefOrBeats = null, opts = {}) {
    if (!world || typeof world !== 'object') {
      throw new TypeError('CameraJourney.fromSpatialWorld requires a SpatialWorld instance');
    }
    const zones = typeof world.listZones === 'function'
      ? world.listZones()
      : (Array.isArray(world.zones) ? world.zones : null);
    if (!zones) {
      throw new TypeError('CameraJourney.fromSpatialWorld requires a valid SpatialWorld with zones');
    }

    const cfg = {
      ...DEFAULT_SPATIAL_OPTIONS,
      ...(isPlainObject(world.options) ? world.options : {}),
      ...this.options,
      ...(isPlainObject(opts) ? opts : {}),
    };
    this.waypoints = [];
    if (zones.length === 0) return this;

    const rawBeats = Array.isArray(briefOrBeats)
      ? briefOrBeats
      : (isPlainObject(briefOrBeats) && Array.isArray(briefOrBeats.beats) ? briefOrBeats.beats : []);
    const briefDuration = isPlainObject(briefOrBeats) && Number.isFinite(briefOrBeats.durationSec)
      ? briefOrBeats.durationSec
      : null;

    const zoneById = new Map();
    const zoneByBeatId = new Map();
    const zoneByChapterId = new Map();
    for (const z of zones) {
      zoneById.set(z.id, z);
      for (const bid of z.beatIds || []) {
        zoneByBeatId.set(bid, z);
      }
      if (z.chapterId && !zoneByChapterId.has(z.chapterId)) {
        zoneByChapterId.set(z.chapterId, z);
      }
    }

    const segments = [];
    if (rawBeats.length > 0) {
      for (let i = 0; i < rawBeats.length; i++) {
        const beat = rawBeats[i];
        const beatId = nfc(beat.id ?? `beat_${i + 1}`);
        const beatZone = (beat.spatialZone ? zoneById.get(nfc(beat.spatialZone)) : null)
          ?? zoneByBeatId.get(beatId)
          ?? (beat.chapter ? zoneByChapterId.get(nfc(beat.chapter)) : null)
          ?? zones[Math.min(i, zones.length - 1)];

        const start = Number.isFinite(beat.start) ? beat.start : i * 3.0;
        const end = Number.isFinite(beat.end) && beat.end > start ? beat.end : start + 3.0;
        const isWorldCamera = beat.camera?.worldSpace === true;
        const targetX = isWorldCamera && Number.isFinite(beat.camera?.x)
          ? beat.camera.x
          : beatZone.x + (Number.isFinite(beat.camera?.x) ? beat.camera.x : 0);
        const targetY = isWorldCamera && Number.isFinite(beat.camera?.y)
          ? beat.camera.y
          : beatZone.y + (Number.isFinite(beat.camera?.y) ? beat.camera.y : 0);
        const targetZoom = clamp(
          Number.isFinite(beat.camera?.zoom) ? beat.camera.zoom : (beatZone.zoom ?? 1.0),
          0.06,
          10,
        );

        const prevSeg = segments[segments.length - 1];
        if (
          prevSeg
          && prevSeg.zone.id === beatZone.id
          && Math.abs(prevSeg.x - targetX) < 1e-3
          && Math.abs(prevSeg.y - targetY) < 1e-3
          && Math.abs(prevSeg.zoom - targetZoom) < 1e-3
        ) {
          prevSeg.end = Math.max(prevSeg.end, end);
          prevSeg.beatIds.push(beatId);
        } else {
          segments.push({
            zone: beatZone,
            start,
            end,
            x: targetX,
            y: targetY,
            zoom: targetZoom,
            beatIds: [beatId],
          });
        }
      }
    } else {
      const slotSec = Number.isFinite(cfg.defaultZoneDurationSec) && cfg.defaultZoneDurationSec > 0
        ? cfg.defaultZoneDurationSec
        : 3.0;
      for (let i = 0; i < zones.length; i++) {
        const z = zones[i];
        segments.push({
          zone: z,
          start: i * slotSec,
          end: (i + 1) * slotSec,
          x: z.x,
          y: z.y,
          zoom: z.zoom ?? 1.0,
          beatIds: [...(z.beatIds || [])],
        });
      }
    }

    const totalEnd = Math.max(
      segments[segments.length - 1].end,
      briefDuration ?? 0,
    );

    const includeOutro = cfg.includeOverviewOutro !== false && zones.length >= 2;
    let outroSpec = null;
    if (includeOutro) {
      const lastSeg = segments[segments.length - 1];
      const lastDur = lastSeg.end - lastSeg.start;
      const extraTail = totalEnd - lastSeg.end;
      if (extraTail >= 0.8) {
        const overview = world.computeOverviewCamera(cfg);
        outroSpec = {
          at: lastSeg.end,
          flightDuration: clamp(extraTail * 0.45, 0.45, cfg.maxTransitionSec),
          dwellDuration: Math.max(0.2, extraTail - clamp(extraTail * 0.45, 0.45, cfg.maxTransitionSec)),
          overview,
        };
      } else if (lastDur >= 1.4) {
        const outroTotal = Math.min(1.6, roundNum(lastDur * 0.36, 4));
        const splitAt = roundNum(lastSeg.end - outroTotal, 4);
        lastSeg.end = splitAt;
        const overview = world.computeOverviewCamera(cfg);
        const flightDur = roundNum(clamp(outroTotal * 0.62, 0.35, cfg.maxTransitionSec), 4);
        outroSpec = {
          at: splitAt,
          flightDuration: flightDur,
          dwellDuration: roundNum(Math.max(0.1, outroTotal - flightDur), 4),
          overview,
        };
      }
    }

    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const segDur = Math.max(0.05, seg.end - seg.start);
      let flightDuration = 0;
      let pathArc = 0;
      let sfx = null;

      if (i > 0) {
        const prev = segments[i - 1];
        const rawFlight = clamp(
          segDur * cfg.transitionRatio,
          cfg.minTransitionSec,
          cfg.maxTransitionSec,
        );
        flightDuration = roundNum(Math.min(segDur * 0.72, rawFlight), 4);
        const dist = Math.hypot(seg.x - prev.x, seg.y - prev.y);
        if (dist > 1 && cfg.pathArcRatio > 0) {
          const sign = i % 2 === 1 ? 1 : -1;
          pathArc = roundNum(sign * dist * cfg.pathArcRatio, 4);
        }
        if (cfg.panSfx) {
          sfx = typeof cfg.panSfx === 'string'
            ? { preset: cfg.panSfx, volume: 0.48 }
            : deepNormalizeStrings(cfg.panSfx);
        }
      }

      const dwellDuration = roundNum(Math.max(0, segDur - flightDuration), 4);
      this.addWaypoint({
        id: `wp_${String(i + 1).padStart(2, '0')}_${seg.zone.id}`,
        zoneId: seg.zone.id,
        at: seg.start,
        flightDuration,
        dwellDuration,
        x: seg.x,
        y: seg.y,
        zoom: seg.zoom,
        ease: cfg.ease,
        pathArc,
        driftAmp: cfg.dwellDriftAmp,
        driftSpeed: cfg.dwellDriftSpeed,
        dwellZoomDelta: cfg.dwellZoomDelta ?? 0.02,
        sfx,
      });
    }

    if (outroSpec) {
      const prev = segments[segments.length - 1];
      const dist = Math.hypot(outroSpec.overview.x - prev.x, outroSpec.overview.y - prev.y);
      const pathArc = dist > 1 && cfg.pathArcRatio > 0
        ? roundNum(-dist * cfg.pathArcRatio * 0.75, 4)
        : 0;
      this.addWaypoint({
        id: 'wp_overview_outro',
        zoneId: 'overview',
        at: outroSpec.at,
        flightDuration: outroSpec.flightDuration,
        dwellDuration: outroSpec.dwellDuration,
        x: outroSpec.overview.x,
        y: outroSpec.overview.y,
        zoom: outroSpec.overview.zoom,
        ease: cfg.ease,
        pathArc,
        driftAmp: Math.min(3.5, cfg.dwellDriftAmp),
        driftSpeed: cfg.dwellDriftSpeed,
        dwellZoomDelta: 0,
        sfx: cfg.panSfx
          ? (typeof cfg.panSfx === 'string'
            ? { preset: cfg.panSfx, volume: 0.45 }
            : deepNormalizeStrings(cfg.panSfx))
          : null,
      });
    }

    return this;
  }

  static fromSpatialWorld(world, briefOrBeats = null, opts = {}) {
    return new CameraJourney(opts).fromSpatialWorld(world, briefOrBeats, opts);
  }

  evaluateAt(t) {
    if (typeof t !== 'number' || !Number.isFinite(t)) {
      throw new TypeError(`CameraJourney.evaluateAt requires a finite timestamp t, got ${t}`);
    }
    if (this.waypoints.length === 0) {
      return {
        x: 0,
        y: 0,
        zoom: 1,
        rotation: 0,
        driftAmp: 0,
        driftSpeed: 0,
        phase: 'idle',
        waypointIndex: -1,
      };
    }

    const time = Math.max(0, t);
    const first = this.waypoints[0];
    if (time < first.at - 1e-9) {
      return {
        x: first.x,
        y: first.y,
        zoom: first.zoom,
        rotation: first.rotation,
        driftAmp: first.driftAmp,
        driftSpeed: first.driftSpeed,
        phase: 'dwell',
        waypointIndex: 0,
      };
    }

    let idx = 0;
    for (let i = 0; i < this.waypoints.length; i++) {
      if (time >= this.waypoints[i].at - 1e-9) {
        idx = i;
      } else {
        break;
      }
    }

    const wp = this.waypoints[idx];
    const next = this.waypoints[idx + 1] ?? null;
    const flightEnd = wp.at + wp.flightDuration;
    const dwellEnd = next ? next.at : flightEnd + wp.dwellDuration;

    if (wp.flightDuration > 0 && time < flightEnd - 1e-9) {
      const prev = idx > 0 ? this.waypoints[idx - 1] : wp;
      const prevZoom = idx > 0 && prev.dwellZoomDelta !== 0
        ? clamp(prev.zoom * (1 + prev.dwellZoomDelta), 0.0501, 10)
        : prev.zoom;
      const u = clamp((time - wp.at) / wp.flightDuration, 0, 1);
      const e = wp._easeFn(u);

      const zoom = Math.exp(lerp(Math.log(prevZoom), Math.log(wp.zoom), e));
      const dx = wp.x - prev.x;
      const dy = wp.y - prev.y;
      const dist = Math.hypot(dx, dy);

      let x;
      let y;
      if (wp.pathArc !== 0 && dist > 1) {
        const nx = -dy / dist;
        const ny = dx / dist;
        const cx = (prev.x + wp.x) * 0.5 + wp.pathArc * nx;
        const cy = (prev.y + wp.y) * 0.5 + wp.pathArc * ny;
        const om = 1 - e;
        x = om * om * prev.x + 2 * om * e * cx + e * e * wp.x;
        y = om * om * prev.y + 2 * om * e * cy + e * e * wp.y;
      } else {
        x = lerp(prev.x, wp.x, e);
        y = lerp(prev.y, wp.y, e);
      }

      const rotation = lerp(prev.rotation, wp.rotation, e);
      const driftAmp = wp.driftAmp * Math.max(0, 1 - Math.sin(Math.PI * u));

      return {
        x,
        y,
        zoom: clamp(zoom, 0.0501, 10),
        rotation,
        driftAmp,
        driftSpeed: wp.driftSpeed,
        phase: 'flight',
        waypointIndex: idx,
      };
    }

    const dwellSpan = Math.max(0, dwellEnd - flightEnd);
    const dwellProgress = dwellSpan > 0 ? clamp((time - flightEnd) / dwellSpan, 0, 1) : 1;
    const zoom = clamp(wp.zoom * (1 + wp.dwellZoomDelta * dwellProgress), 0.0501, 10);

    return {
      x: wp.x,
      y: wp.y,
      zoom,
      rotation: wp.rotation,
      driftAmp: wp.driftAmp,
      driftSpeed: wp.driftSpeed,
      phase: 'dwell',
      waypointIndex: idx,
    };
  }

  schedule(timeline, cameraOrOpts = null) {
    if (!timeline || typeof timeline.action !== 'function') {
      throw new TypeError('CameraJourney.schedule requires a valid Timeline instance');
    }

    let camera = null;
    if (cameraOrOpts && typeof cameraOrOpts === 'object') {
      if (isPlainObject(cameraOrOpts) && cameraOrOpts.camera) {
        camera = cameraOrOpts.camera;
      } else if (
        typeof cameraOrOpts.x === 'number'
        && typeof cameraOrOpts.y === 'number'
        && typeof cameraOrOpts.zoom === 'number'
      ) {
        camera = cameraOrOpts;
      }
    }
    if (!camera && timeline._cameras instanceof Set) {
      camera = timeline._cameras.values().next().value ?? null;
    }
    if (!camera || typeof camera !== 'object') {
      throw new TypeError(
        'CameraJourney.schedule requires a Camera instance (pass camera or register via timeline.registerCamera)',
      );
    }
    if (typeof timeline.registerCamera === 'function') {
      timeline.registerCamera(camera);
    }

    const applyState = (globalTime) => {
      const state = this.evaluateAt(globalTime);
      camera.x = state.x;
      camera.y = state.y;
      camera.zoom = state.zoom;
      camera.rotation = state.rotation;
      camera.driftAmp = state.driftAmp;
      camera.driftSpeed = state.driftSpeed;
    };

    for (let i = 0; i < this.waypoints.length; i++) {
      const wp = this.waypoints[i];
      const next = this.waypoints[i + 1] ?? null;
      const flightEnd = wp.at + wp.flightDuration;
      const dwellEnd = next ? next.at : flightEnd + wp.dwellDuration;

      if (wp.flightDuration > 0) {
        timeline.action(
          wp.at,
          wp.flightDuration,
          (_p, globalTime) => {
            applyState(globalTime);
          },
          {
            target: camera,
            persist: true,
            advance: false,
            label: `${wp.id}_flight`,
            ...(wp.sfx ? { sfx: wp.sfx, autoPan: false } : {}),
          },
        );
      }

      const dwellSpan = dwellEnd - flightEnd;
      if (dwellSpan > 1e-6 || wp.flightDuration <= 0) {
        timeline.action(
          flightEnd,
          Math.max(0.0001, dwellSpan),
          (_p, globalTime) => {
            applyState(globalTime);
          },
          {
            target: camera,
            persist: true,
            advance: false,
            label: `${wp.id}_dwell`,
            ...((wp.flightDuration <= 0 && wp.sfx) ? { sfx: wp.sfx, autoPan: false } : {}),
          },
        );
      }
    }

    return this;
  }
}

/**
 * Group a validated DirectorBrief into non-overlapping SpatialWorld zones and a CameraJourney,
 * inserting automated TransformMatchingMath annotations across adjacent LaTeX beats.
 */
export function briefToSpatialWorld(briefOrJson, options = {}) {
  const safeOpts = isPlainObject(options) ? options : {};
  const cfg = validateSpatialOptions(safeOpts);
  const brief = validateDirectorBrief(briefOrJson);

  const groupBy = safeOpts.groupBy ?? 'auto';
  const autoTransformMath = cfg.autoTransformMath !== false;

  const chapterById = new Map();
  for (const ch of brief.chapters) {
    chapterById.set(ch.id, ch);
  }

  const hasExplicitZones = brief.beats.some((b) => typeof b.spatialZone === 'string' && b.spatialZone.length > 0);
  const zoneGroups = [];
  const groupMap = new Map();

  for (let i = 0; i < brief.beats.length; i++) {
    const beat = brief.beats[i];
    let key;
    let label;
    let chapterId = beat.chapter ?? null;

    if (beat.spatialZone) {
      key = beat.spatialZone;
      label = chapterById.get(beat.chapter)?.title ?? key;
    } else if (groupBy === 'beat' || (groupBy === 'auto' && !hasExplicitZones && brief.chapters.length < 2 && brief.beats.length <= 8)) {
      key = `zone_${String(i + 1).padStart(2, '0')}_${beat.id}`;
      label = chapterById.get(beat.chapter)?.title ?? beat.id.toUpperCase();
    } else if (groupBy === 'chapter' || (groupBy === 'auto' && brief.chapters.length >= 2)) {
      key = beat.chapter ?? `zone_${String(i + 1).padStart(2, '0')}_${beat.id}`;
      label = chapterById.get(beat.chapter)?.title ?? beat.id.toUpperCase();
    } else {
      const bucket = Math.floor(i / 2);
      key = `zone_${String(bucket + 1).padStart(2, '0')}`;
      label = chapterById.get(beat.chapter)?.title ?? `ACT ${bucket + 1}`;
    }

    let grp = groupMap.get(key);
    if (!grp) {
      grp = {
        id: sanitizeId(key, `zone_${zoneGroups.length + 1}`),
        key,
        label: nfc(label),
        chapterId,
        beats: [],
        beatIds: [],
      };
      groupMap.set(key, grp);
      zoneGroups.push(grp);
    }
    grp.beats.push(beat);
    grp.beatIds.push(beat.id);
  }

  // Ensure <= 2 simultaneous chromatic hues when TimelineRuler (#EAB308) is mounted:
  // pick at most 1 non-amber focal accent from brief.accentBudget alongside #EAB308.
  const nonAmberAccents = brief.accentBudget.filter((c) => c.toLowerCase() !== PALETTE.accentAmber.toLowerCase());
  const hasAmber = brief.accentBudget.some((c) => c.toLowerCase() === PALETTE.accentAmber.toLowerCase());
  const zonePalette = hasAmber
    ? (nonAmberAccents.length > 0 ? [PALETTE.accentAmber, nonAmberAccents[0]] : [PALETTE.accentAmber])
    : (nonAmberAccents.length > 0 ? [nonAmberAccents[0]] : []);

  // Automated TransformMatchingMath detection across adjacent LaTeX beats
  const annotatedBeats = brief.beats.map((b) => ({
    ...b,
    extractedLatex: extractSafeLatex(b),
  }));
  const mathMorphs = [];

  if (autoTransformMath) {
    for (let i = 0; i < annotatedBeats.length - 1; i++) {
      const a = annotatedBeats[i];
      const b = annotatedBeats[i + 1];
      if (!a.extractedLatex || !b.extractedLatex || a.extractedLatex === b.extractedLatex) continue;
      const sharedTokens = computeSharedLatexTokens(a.extractedLatex, b.extractedLatex);
      if (sharedTokens.length >= 2) {
        const morph = {
          fromBeatId: a.id,
          toBeatId: b.id,
          source: a.extractedLatex,
          target: b.extractedLatex,
          sharedTokens,
          pathArc: 0.45,
        };
        b.transformMath = morph;
        mathMorphs.push(morph);
      }
    }
  }

  const beatById = new Map(annotatedBeats.map((b) => [b.id, b]));
  const zoneIdByBeatId = new Map();
  for (const grp of zoneGroups) {
    for (const bid of grp.beatIds) {
      zoneIdByBeatId.set(bid, grp.id);
    }
  }

  const zoneSpecs = zoneGroups.map((grp, idx) => {
    const primaryBeat = beatById.get(grp.beatIds[0]);
    const morphBeat = grp.beatIds.map((bid) => beatById.get(bid)).find((b) => b?.transformMath);
    const transformFromZoneId = morphBeat?.transformMath
      ? (zoneIdByBeatId.get(morphBeat.transformMath.fromBeatId) ?? null)
      : null;

    return {
      id: grp.id,
      index: idx,
      label: grp.label,
      chapterId: grp.chapterId,
      beatIds: grp.beatIds,
      width: cfg.zoneWidth,
      height: cfg.zoneHeight,
      zoom: Number.isFinite(primaryBeat?.camera?.zoom) ? clamp(primaryBeat.camera.zoom, 0.06, 10) : 1.0,
      padding: Math.max(LAYOUT.safeX, LAYOUT.rulerHeight, 140),
      accentColor: zonePalette.length > 0 ? zonePalette[idx % zonePalette.length] : null,
      latex: primaryBeat?.extractedLatex ?? null,
      transformFromZoneId,
    };
  });

  const world = new SpatialWorld({
    id: `${brief.id}_world`,
    width: brief.width,
    height: brief.height,
    ...cfg,
  });
  world.autoPlaceZones(zoneSpecs, cfg);

  const beatsWithZones = annotatedBeats.map((b) => ({
    ...b,
    spatialZone: zoneIdByBeatId.get(b.id) ?? b.spatialZone ?? null,
  }));
  const normalizedBrief = { ...brief, beats: beatsWithZones };

  const journey = CameraJourney.fromSpatialWorld(world, normalizedBrief, cfg);
  const lastWp = journey.waypoints[journey.waypoints.length - 1];
  const lastBeatEnd = beatsWithZones[beatsWithZones.length - 1]?.end ?? 0;
  const durationSec = Math.max(
    brief.durationSec ?? 0,
    lastBeatEnd,
    lastWp ? lastWp.at + lastWp.flightDuration + lastWp.dwellDuration : 1,
  );

  return {
    brief: normalizedBrief,
    world,
    zones: world.listZones(),
    waypoints: journey.waypoints.map((w) => ({ ...w })),
    journey,
    overviewCamera: world.computeOverviewCamera(cfg),
    mathMorphs,
    durationSec: roundNum(durationSec, 4),
    options: cfg,
  };
}

/**
 * Convert a DirectorBrief into a SpatialWorld Excalidraw v2 JSON storyboard
 * with `worldFrame: true` frames and `appState.fremionSpatialWorld`.
 */
export function briefToSpatialExcalidraw(briefOrJson, options = {}) {
  const safeOpts = isPlainObject(options) ? options : {};
  const spatial = safeOpts._spatial ?? briefToSpatialWorld(briefOrJson, safeOpts);
  const { brief, world, zones, waypoints, mathMorphs } = spatial;
  const W = brief.width;
  const H = brief.height;
  const elements = [];

  const beatById = new Map(brief.beats.map((b) => [b.id, b]));

  for (let zIdx = 0; zIdx < zones.length; zIdx++) {
    const zone = zones[zIdx];
    const frameId = `frame_${zone.id}`;
    const fw = zone.width;
    const fh = zone.height;
    const fx = roundNum(zone.x + W * 0.5 - fw * 0.5, 2);
    const fy = roundNum(zone.y + H * 0.5 - fh * 0.5, 2);

    const firstBeat = beatById.get(zone.beatIds[0]);
    const lastBeat = beatById.get(zone.beatIds[zone.beatIds.length - 1]);
    const zoneEnter = firstBeat?.start ?? 0;
    const zoneEnd = lastBeat?.end ?? zoneEnter + 3;

    elements.push({
      id: frameId,
      type: 'frame',
      x: fx,
      y: fy,
      width: fw,
      height: fh,
      angle: 0,
      strokeColor: PALETTE.inkFaint,
      backgroundColor: 'transparent',
      opacity: 100,
      name: zone.label,
      seed: makeSeed(frameId),
      version: 1,
      isDeleted: false,
      customData: {
        fremion: {
          nodeType: 'Group',
          nodeId: zone.id,
          spatialZone: zone.id,
          worldFrame: true,
          beatId: firstBeat?.id ?? null,
          enterAt: 0,
          duration: 0.3,
          ease: 'expo.out',
        },
      },
    });

    // Zone chapter header at top safe band (local y = -380)
    const headerW = 1100;
    const headerH = 44;
    const headerText = `${String(zIdx + 1).padStart(2, '0')} · ${zone.label}`.normalize('NFC');
    elements.push({
      id: `${zone.id}_header`,
      type: 'text',
      x: roundNum(fx + fw * 0.5 - headerW * 0.5, 2),
      y: roundNum(fy + fh * 0.5 - 380 - headerH * 0.5, 2),
      width: headerW,
      height: headerH,
      angle: 0,
      strokeColor: PALETTE.inkMuted,
      backgroundColor: 'transparent',
      opacity: 100,
      text: headerText,
      originalText: headerText,
      fontSize: 24,
      fontFamily: 3,
      textAlign: 'center',
      verticalAlign: 'middle',
      containerId: null,
      frameId,
      boundElements: null,
      seed: makeSeed(`${zone.id}_header`),
      version: 1,
      isDeleted: false,
      customData: {
        fremion: {
          nodeType: 'TextNode',
          nodeId: `${zone.id}_header`,
          spatialZone: zone.id,
          beatId: firstBeat?.id ?? null,
          enterAt: zoneEnter,
          duration: 0.25,
          ease: 'expo.out',
          initialOpacity: zIdx === 0 ? 1 : 0,
          targetOpacity: 1,
        },
      },
    });

    for (let bIdx = 0; bIdx < zone.beatIds.length; bIdx++) {
      const beat = beatById.get(zone.beatIds[bIdx]);
      if (!beat) continue;
      const beatDur = beat.end - beat.start;
      const isZoneFirst = bIdx === 0;
      const isZoneLast = bIdx === zone.beatIds.length - 1;
      const enterDur = roundNum(Math.min(0.28, Math.max(0.05, beatDur * 0.22)), 4);
      const initialOpacity = zIdx === 0 && isZoneFirst && beat.start === 0 ? 1 : 0;
      const exitDuration = roundNum(Math.min(0.24, Math.max(0.05, beatDur * 0.2)), 4);
      const exitAt = !isZoneLast
        ? roundNum(Math.max(beat.start + enterDur * 0.6, beat.end - exitDuration - 0.02), 4)
        : (zIdx < zones.length - 1 ? roundNum(Math.max(beat.start + 0.1, zoneEnd - exitDuration), 4) : undefined);

      const timingBase = {
        spatialZone: zone.id,
        beatId: beat.id,
        enterAt: roundNum(beat.start, 4),
        duration: enterDur,
        ease: 'expo.out',
        initialOpacity,
        targetOpacity: 1,
        ...(exitAt !== undefined ? { exitAt, exitDuration } : {}),
      };

      const focalCenterY = -90;
      const boxId = `${beat.id}_highlight`;
      if (zone.accentColor) {
        const boxW = 860;
        const boxH = 180;
        elements.push({
          id: boxId,
          type: 'rectangle',
          x: roundNum(fx + fw * 0.5 - boxW * 0.5, 2),
          y: roundNum(fy + fh * 0.5 + focalCenterY - boxH * 0.5, 2),
          width: boxW,
          height: boxH,
          angle: 0,
          strokeColor: zone.accentColor,
          backgroundColor: 'transparent',
          fillStyle: 'solid',
          strokeWidth: 1.5,
          strokeStyle: 'solid',
          roughness: 0,
          roundness: { type: 3 },
          opacity: 100,
          frameId,
          boundElements: null,
          seed: makeSeed(boxId),
          version: 1,
          isDeleted: false,
          customData: {
            fremion: {
              ...timingBase,
              nodeType: 'HighlightBox',
              nodeId: boxId,
            },
          },
        });
      }

      const focalId = `${beat.id}_focal`;
      if (beat.transformMath) {
        const focalW = 780;
        const focalH = 130;
        const mathText = `$$${beat.transformMath.target}$$`;
        elements.push({
          id: focalId,
          type: 'text',
          x: roundNum(fx + fw * 0.5 - focalW * 0.5, 2),
          y: roundNum(fy + fh * 0.5 + focalCenterY - focalH * 0.5, 2),
          width: focalW,
          height: focalH,
          angle: 0,
          strokeColor: PALETTE.inkPure,
          backgroundColor: 'transparent',
          opacity: 100,
          text: mathText,
          originalText: mathText,
          fontSize: 40,
          fontFamily: 3,
          textAlign: 'center',
          verticalAlign: 'middle',
          containerId: zone.accentColor ? boxId : null,
          frameId,
          boundElements: null,
          seed: makeSeed(focalId),
          version: 1,
          isDeleted: false,
          customData: {
            fremion: {
              ...timingBase,
              nodeType: 'TransformMatchingMath',
              nodeId: focalId,
              latex: beat.transformMath.target,
              sfx: beat.sfx,
              props: {
                source: beat.transformMath.source,
                target: beat.transformMath.target,
                pathArc: beat.transformMath.pathArc,
                displayMode: true,
                throwOnError: false,
              },
            },
          },
        });
      } else if (beat.extractedLatex) {
        const focalW = 760;
        const focalH = 120;
        const mathText = `$$${beat.extractedLatex}$$`;
        elements.push({
          id: focalId,
          type: 'text',
          x: roundNum(fx + fw * 0.5 - focalW * 0.5, 2),
          y: roundNum(fy + fh * 0.5 + focalCenterY - focalH * 0.5, 2),
          width: focalW,
          height: focalH,
          angle: 0,
          strokeColor: PALETTE.inkPure,
          backgroundColor: 'transparent',
          opacity: 100,
          text: mathText,
          originalText: mathText,
          fontSize: 40,
          fontFamily: 3,
          textAlign: 'center',
          verticalAlign: 'middle',
          containerId: zone.accentColor ? boxId : null,
          frameId,
          boundElements: null,
          seed: makeSeed(focalId),
          version: 1,
          isDeleted: false,
          customData: {
            fremion: {
              ...timingBase,
              nodeType: 'MathExpr',
              nodeId: focalId,
              latex: beat.extractedLatex,
              sfx: beat.sfx,
              props: { displayMode: true, throwOnError: false },
            },
          },
        });
      } else {
        const focalRaw = zIdx === 0 && isZoneFirst ? brief.hookParadox : (beat.visualIntent || beat.narration);
        const focalText = wrapTextLines(focalRaw, 40, 3);
        const focalLines = focalText.split('\n').length;
        const focalW = 800;
        const focalH = Math.max(48, Math.round(focalLines * 32 * 1.35));
        elements.push({
          id: focalId,
          type: 'text',
          x: roundNum(fx + fw * 0.5 - focalW * 0.5, 2),
          y: roundNum(fy + fh * 0.5 + focalCenterY - focalH * 0.5, 2),
          width: focalW,
          height: focalH,
          angle: 0,
          strokeColor: PALETTE.inkPure,
          backgroundColor: 'transparent',
          opacity: 100,
          text: focalText,
          originalText: focalText,
          fontSize: 32,
          fontFamily: 1,
          textAlign: 'center',
          verticalAlign: 'middle',
          containerId: zone.accentColor ? boxId : null,
          frameId,
          boundElements: null,
          seed: makeSeed(focalId),
          version: 1,
          isDeleted: false,
          customData: {
            fremion: {
              ...timingBase,
              nodeType: 'TextNode',
              nodeId: focalId,
              sfx: beat.sfx,
            },
          },
        });
      }

      const ruleW = 320;
      elements.push({
        id: `${beat.id}_rule`,
        type: 'line',
        x: roundNum(fx + fw * 0.5 - ruleW * 0.5, 2),
        y: roundNum(fy + fh * 0.5 + 45, 2),
        width: ruleW,
        height: 2,
        angle: 0,
        points: [[0, 0], [ruleW, 0]],
        strokeColor: zone.accentColor ?? PALETTE.inkMuted,
        backgroundColor: 'transparent',
        fillStyle: 'solid',
        strokeWidth: 2,
        strokeStyle: 'solid',
        roughness: 0,
        opacity: 100,
        frameId,
        boundElements: null,
        seed: makeSeed(`${beat.id}_rule`),
        version: 1,
        isDeleted: false,
        customData: {
          fremion: {
            ...timingBase,
            nodeType: 'VectorPath',
            nodeId: `${beat.id}_rule`,
          },
        },
      });

      const wrappedNarration = wrapTextLines(beat.narration, 46, 4);
      const narLines = wrappedNarration.split('\n').length;
      const narH = Math.max(46, Math.round(narLines * 28 * 1.35));
      const narW = 920;
      elements.push({
        id: `${beat.id}_narration`,
        type: 'text',
        x: roundNum(fx + fw * 0.5 - narW * 0.5, 2),
        y: roundNum(fy + fh * 0.5 + 185 - narH * 0.5, 2),
        width: narW,
        height: narH,
        angle: 0,
        strokeColor: PALETTE.ink,
        backgroundColor: 'transparent',
        opacity: 100,
        text: wrappedNarration,
        originalText: wrappedNarration,
        fontSize: 28,
        fontFamily: 1,
        textAlign: 'center',
        verticalAlign: 'middle',
        containerId: null,
        frameId,
        boundElements: null,
        seed: makeSeed(`${beat.id}_narration`),
        version: 1,
        isDeleted: false,
        customData: {
          fremion: {
            ...timingBase,
            nodeType: 'TextNode',
            nodeId: `${beat.id}_narration`,
          },
        },
      });
    }
  }

  return {
    type: 'excalidraw',
    version: 2,
    source: 'fremion-studio',
    elements,
    appState: {
      gridSize: null,
      viewBackgroundColor: safeOpts.viewBackgroundColor ?? PALETTE.bg,
      theme: 'dark',
      fremionBrief: deepNormalizeStrings(brief),
      fremionSpatialWorld: {
        version: 2,
        id: world.id,
        layout: spatial.options.layout,
        options: { ...spatial.options },
        overviewCamera: spatial.overviewCamera,
        zones: spatial.zones,
        waypoints,
        mathMorphs,
      },
    },
    files: {},
  };
}

/**
 * Generate a deterministic, 100% browser-safe Director v2 ESM scene module
 * featuring SpatialWorld zone Groups, CameraJourney, TimelineRuler HUD,
 * MockSilentVoiceAdapter (or guarded local-optional loader), and optional
 * choreography / TransitionSeries.
 */
export function directorV2SceneModule(briefOrJson, options = {}) {
  const safeOpts = isPlainObject(options) ? options : {};
  const spatial = safeOpts._spatial ?? briefToSpatialWorld(briefOrJson, safeOpts);
  const { brief, zones, waypoints, options: spatialOpts, durationSec } = spatial;

  const width = brief.width;
  const height = brief.height;
  const fps = brief.fps;
  const durationInFrames = Math.max(1, Math.round(durationSec * fps));
  const useLocalOptional = safeOpts.voiceover === 'local-optional';
  const useChoreography = safeOpts.useChoreography !== false;
  const useTransitionSeries = Boolean(safeOpts.useTransitionSeries ?? spatialOpts.useTransitionSeries);
  const synthesizeVoiceover = safeOpts.synthesizeVoiceover !== false;

  const blueprintCamera = isPlainObject(safeOpts.camera) ? safeOpts.camera : null;
  const blueprintWaypoints = Array.isArray(safeOpts.spatialWorld?.waypoints)
    ? safeOpts.spatialWorld.waypoints
    : null;

  const resolvedWaypoints = (blueprintWaypoints ?? waypoints).map((wp) => {
    const camDriftAmp = Number.isFinite(blueprintCamera?.driftAmp) ? blueprintCamera.driftAmp : wp.driftAmp;
    const camDriftSpeed = Number.isFinite(blueprintCamera?.driftSpeed) ? blueprintCamera.driftSpeed : wp.driftSpeed;
    const camDwellZoomDelta = Number.isFinite(blueprintCamera?.dwellZoomDelta)
      ? Math.max(wp.dwellZoomDelta ?? 0, blueprintCamera.dwellZoomDelta)
      : (wp.dwellZoomDelta ?? 0);
    return {
      ...wp,
      driftAmp: camDriftAmp,
      driftSpeed: camDriftSpeed,
      dwellZoomDelta: camDwellZoomDelta,
    };
  });

  const explicitImport = safeOpts.importFrom ?? safeOpts.sdkImportPath ?? null;
  const lines = [];

  if (explicitImport) {
    const voImports = useLocalOptional
      ? 'MockSilentVoiceAdapter, loadLocalVoiceoverAdapter'
      : 'MockSilentVoiceAdapter';
    lines.push(
      `import { PALETTE, LAYOUT, Group, TextNode, MathExpr, VectorPath, HighlightBox, TransformMatchingMath, TimelineRuler, ${voImports}, SpatialWorld, CameraJourney } from ${JSON.stringify(explicitImport)};`,
    );
  } else {
    const paletteUrl = new URL('../core/palette.js', import.meta.url).href;
    const nodeUrl = new URL('../core/node.js', import.meta.url).href;
    const textUrl = new URL('../primitives/text-node.js', import.meta.url).href;
    const mathUrl = new URL('../primitives/math-expr.js', import.meta.url).href;
    const pathUrl = new URL('../primitives/vector-path.js', import.meta.url).href;
    const annUrl = new URL('../primitives/annotations.js', import.meta.url).href;
    const tmathUrl = new URL('../primitives/transform-matching-math.js', import.meta.url).href;
    const rulerUrl = new URL('../primitives/timeline-ruler.js', import.meta.url).href;
    const voUrl = new URL('../audio/voiceover-adapter.js', import.meta.url).href;
    const spatialUrl = new URL('./spatial-world.js', import.meta.url).href;

    lines.push(`import { PALETTE, LAYOUT } from ${JSON.stringify(paletteUrl)};`);
    lines.push(`import { Group } from ${JSON.stringify(nodeUrl)};`);
    lines.push(`import { TextNode } from ${JSON.stringify(textUrl)};`);
    lines.push(`import { MathExpr } from ${JSON.stringify(mathUrl)};`);
    lines.push(`import { VectorPath } from ${JSON.stringify(pathUrl)};`);
    lines.push(`import { HighlightBox } from ${JSON.stringify(annUrl)};`);
    lines.push(`import { TransformMatchingMath } from ${JSON.stringify(tmathUrl)};`);
    lines.push(`import { TimelineRuler } from ${JSON.stringify(rulerUrl)};`);
    lines.push(
      `import { ${useLocalOptional ? 'MockSilentVoiceAdapter, loadLocalVoiceoverAdapter' : 'MockSilentVoiceAdapter'} } from ${JSON.stringify(voUrl)};`,
    );
    lines.push(`import { SpatialWorld, CameraJourney } from ${JSON.stringify(spatialUrl)};`);
  }

  lines.push('');
  lines.push(`export const id = ${JSON.stringify(nfc(brief.id))};`);
  lines.push(`export const width = ${width};`);
  lines.push(`export const height = ${height};`);
  lines.push(`export const fps = ${fps};`);
  lines.push(`export const durationInFrames = ${durationInFrames};`);
  lines.push('export const defaultProps = {};');
  lines.push('');
  lines.push('export async function setup(ctx) {');
  lines.push('  const { stage, camera, timeline, renderGate } = ctx;');
  lines.push(`  const brief = ${JSON.stringify(deepNormalizeStrings(brief))};`);
  lines.push('  stage.meta = { ...(stage.meta || {}), fremionBrief: brief };');
  lines.push('  timeline.loadBeats(brief);');
  lines.push('');

  if (synthesizeVoiceover) {
    lines.push('  const isNodeRuntime = typeof process !== \'undefined\' && Boolean(process.versions?.node);');
    lines.push('  let voiceoverDir = ctx.props?.voiceoverDir;');
    lines.push('  if (isNodeRuntime && !voiceoverDir) {');
    lines.push('    const osMod = await import(\'node:os\');');
    lines.push('    const pathMod = await import(\'node:path\');');
    lines.push('    voiceoverDir = pathMod.join(osMod.tmpdir(), `fremion-vo-${brief.id}`);');
    lines.push('  }');
    if (useLocalOptional) {
      lines.push('  const useLocalVoice = ctx.props?.useLocalVoiceover === true || (isNodeRuntime && process.env?.FREMION_USE_LOCAL_TTS === \'1\');');
      lines.push('  const voiceAdapter = useLocalVoice ? await loadLocalVoiceoverAdapter({ fallbackToMock: true }) : new MockSilentVoiceAdapter({ wordsPerMinuteVi: 185 });');
    } else {
      lines.push('  const voiceAdapter = new MockSilentVoiceAdapter({ wordsPerMinuteVi: 185 });');
    }
    lines.push('  if (ctx.props?.skipVoiceover !== true) {');
    lines.push('    for (const beat of brief.beats) {');
    lines.push('      const voRes = await voiceAdapter.synthesize({ text: beat.narration, language: brief.language, outputDir: voiceoverDir });');
    lines.push('      timeline.addVoice({ beatId: beat.id, time: beat.start, text: beat.narration, adapterResult: voRes, volume: 0.9 });');
    lines.push('    }');
    lines.push('  }');
    lines.push('');
  }

  lines.push(`  const spatialWorld = new SpatialWorld(${JSON.stringify({ id: `${brief.id}_world`, width, height, ...spatialOpts })});`);
  lines.push(`  const zonesData = ${JSON.stringify(zones)};`);
  lines.push('  for (const z of zonesData) {');
  lines.push('    spatialWorld.addZone(z);');
  lines.push('  }');
  lines.push('');

  const wpByZone = new Map();
  for (const wp of resolvedWaypoints) {
    if (wp.zoneId && wp.zoneId !== 'overview' && !wpByZone.has(wp.zoneId)) {
      wpByZone.set(wp.zoneId, wp);
    }
  }
  const overviewWp = resolvedWaypoints.find((w) => w.zoneId === 'overview') ?? null;

  const beatById = new Map(brief.beats.map((b) => [b.id, b]));
  const zoneGroupVars = [];

  for (let zIdx = 0; zIdx < zones.length; zIdx++) {
    const zone = zones[zIdx];
    const grpVar = `grp_${sanitizeId(zone.id, `zone_${zIdx + 1}`)}`;
    zoneGroupVars.push({ grpVar, zone });

    lines.push(
      `  const ${grpVar} = new Group(${JSON.stringify({
        id: zone.id,
        x: zone.x,
        y: zone.y,
        opacity: 1,
        meta: { spatialZone: zone.id, label: zone.label, worldFrame: true },
      })});`,
    );
    lines.push(`  stage.add(${grpVar});`);

    const headerVar = `${grpVar}_header`;
    const firstBeat = beatById.get(zone.beatIds[0]);
    const lastBeat = beatById.get(zone.beatIds[zone.beatIds.length - 1]);
    const wpZone = wpByZone.get(zone.id);
    const zoneEnter = roundNum(wpZone ? wpZone.at + wpZone.flightDuration * 0.55 : (firstBeat?.start ?? 0), 4);
    const zoneEnd = roundNum(lastBeat?.end ?? zoneEnter + 3, 4);
    const nextWp = zIdx + 1 < zones.length ? wpByZone.get(zones[zIdx + 1].id) : null;
    const zoneFadeOutAt = nextWp
      ? roundNum(Math.max(zoneEnter + 0.1, nextWp.at - 0.05), 4)
      : (overviewWp ? roundNum(Math.max(zoneEnter + 0.1, overviewWp.at - 0.05), 4) : null);

    const headerInitialOp = zIdx === 0 ? 1 : 0;
    const headerText = `${String(zIdx + 1).padStart(2, '0')} · ${zone.label}`.normalize('NFC');
    lines.push(
      `  const ${headerVar} = new TextNode({ ...${JSON.stringify({
        id: `${zone.id}_header`,
        text: headerText,
        x: 0,
        y: -380,
        fontSize: 24,
        fontFamily: 'mono',
        color: PALETTE.inkMuted,
        align: 'center',
        verticalAlign: 'middle',
        opacity: headerInitialOp,
        meta: { spatialZone: zone.id, beatId: firstBeat?.id ?? null },
      })}, renderGate });`,
    );
    lines.push(`  ${grpVar}.add(${headerVar});`);
    if (headerInitialOp === 0) {
      lines.push(`  timeline.to(${headerVar}, { opacity: 1 }, ${JSON.stringify({ at: zoneEnter, duration: 0.25, ease: 'expo.out' })});`);
    }
    if (zoneFadeOutAt !== null) {
      lines.push(`  timeline.to(${headerVar}, { opacity: 0.12 }, ${JSON.stringify({ at: zoneFadeOutAt, duration: 0.22, ease: 'power2.inOut' })});`);
    }
    if (overviewWp) {
      const overviewArrive = roundNum(overviewWp.at + overviewWp.flightDuration * 0.5, 4);
      lines.push(`  timeline.to(${headerVar}, { opacity: 1 }, ${JSON.stringify({ at: overviewArrive, duration: 0.3, ease: 'expo.out' })});`);
    }

    for (let bIdx = 0; bIdx < zone.beatIds.length; bIdx++) {
      const beat = beatById.get(zone.beatIds[bIdx]);
      if (!beat) continue;

      const isZoneFirst = bIdx === 0;
      const isZoneLast = bIdx === zone.beatIds.length - 1;
      const beatDur = beat.end - beat.start;
      const beatEnter = zIdx === 0 && isZoneFirst
        ? roundNum(beat.start, 4)
        : (isZoneFirst ? zoneEnter : roundNum(beat.start, 4));
      const initialOp = zIdx === 0 && isZoneFirst && beat.start === 0 ? 1 : 0;
      const enterDur = roundNum(Math.min(0.28, Math.max(0.05, beatDur * 0.22)), 4);
      const exitDur = roundNum(Math.min(0.24, Math.max(0.05, beatDur * 0.2)), 4);
      const beatExitAt = !isZoneLast
        ? roundNum(Math.max(beatEnter + enterDur * 0.6, beat.end - exitDur - 0.02), 4)
        : zoneFadeOutAt;

      const prefix = `${grpVar}_b${bIdx + 1}`;
      const commonMeta = { spatialZone: zone.id, beatId: beat.id };

      if (zone.accentColor) {
        const hlVar = `${prefix}_hl`;
        lines.push(
          `  const ${hlVar} = new HighlightBox(${JSON.stringify({
            id: `${beat.id}_highlight`,
            x: 0,
            y: -90,
            width: 860,
            height: 180,
            color: zone.accentColor,
            strokeWidth: 1.5,
            fill: null,
            fillOpacity: 0.1,
            radius: 4,
            opacity: initialOp,
            meta: { ...commonMeta, allowOverlap: true },
          })});`,
        );
        lines.push(`  ${grpVar}.add(${hlVar});`);
        if (initialOp === 0) {
          lines.push(`  timeline.to(${hlVar}, { opacity: 1 }, ${JSON.stringify({ at: beatEnter, duration: enterDur, ease: 'expo.out' })});`);
        }
        if (beatExitAt !== null) {
          lines.push(`  timeline.to(${hlVar}, { opacity: 0.12 }, ${JSON.stringify({ at: beatExitAt, duration: exitDur, ease: 'power2.inOut' })});`);
        }
      }

      const focalVar = `${prefix}_focal`;
      if (beat.transformMath) {
        lines.push(
          `  const ${focalVar} = new TransformMatchingMath({ ...${JSON.stringify({
            id: `${beat.id}_focal`,
            source: beat.transformMath.source,
            target: beat.transformMath.target,
            pathArc: beat.transformMath.pathArc,
            x: 0,
            y: -90,
            fontSize: 40,
            color: PALETTE.inkPure,
            displayMode: true,
            throwOnError: false,
            progress: 0,
            opacity: initialOp,
            meta: commonMeta,
          })}, renderGate });`,
        );
        lines.push(`  ${grpVar}.add(${focalVar});`);
        if (initialOp === 0) {
          lines.push(`  timeline.to(${focalVar}, { opacity: 1 }, ${JSON.stringify({ at: beatEnter, duration: Math.min(0.18, enterDur), ease: 'expo.out' })});`);
        }
        const morphDur = roundNum(Math.max(0.35, Math.min(1.1, beatDur * 0.55)), 4);
        lines.push(`  timeline.to(${focalVar}, { progress: 1 }, ${JSON.stringify({ at: roundNum(beatEnter + 0.08, 4), duration: morphDur, ease: 'power3.inOut' })});`);
        if (beatExitAt !== null) {
          lines.push(`  timeline.to(${focalVar}, { opacity: ${isZoneLast ? 0.12 : 0} }, ${JSON.stringify({ at: beatExitAt, duration: exitDur, ease: 'power2.inOut' })});`);
        }
      } else if (beat.extractedLatex) {
        lines.push(
          `  const ${focalVar} = new MathExpr({ ...${JSON.stringify({
            id: `${beat.id}_focal`,
            latex: beat.extractedLatex,
            x: 0,
            y: -90,
            fontSize: 40,
            color: PALETTE.inkPure,
            displayMode: true,
            throwOnError: false,
            opacity: initialOp,
            meta: commonMeta,
          })}, renderGate });`,
        );
        lines.push(`  ${grpVar}.add(${focalVar});`);
        if (initialOp === 0) {
          lines.push(`  timeline.to(${focalVar}, { opacity: 1 }, ${JSON.stringify({ at: beatEnter, duration: enterDur, ease: 'expo.out' })});`);
        }
        if (beatExitAt !== null) {
          lines.push(`  timeline.to(${focalVar}, { opacity: ${isZoneLast ? 0.12 : 0} }, ${JSON.stringify({ at: beatExitAt, duration: exitDur, ease: 'power2.inOut' })});`);
        }
      } else {
        const focalRaw = zIdx === 0 && isZoneFirst ? brief.hookParadox : (beat.visualIntent || beat.narration);
        const focalText = wrapTextLines(focalRaw, 40, 3);
        lines.push(
          `  const ${focalVar} = new TextNode({ ...${JSON.stringify({
            id: `${beat.id}_focal`,
            text: focalText,
            x: 0,
            y: -90,
            fontSize: 32,
            fontFamily: 'sans',
            color: PALETTE.inkPure,
            align: 'center',
            verticalAlign: 'middle',
            opacity: initialOp,
            meta: commonMeta,
          })}, renderGate });`,
        );
        lines.push(`  ${grpVar}.add(${focalVar});`);
        if (initialOp === 0) {
          lines.push(`  timeline.to(${focalVar}, { opacity: 1 }, ${JSON.stringify({ at: beatEnter, duration: enterDur, ease: 'expo.out' })});`);
        }
        if (beatExitAt !== null) {
          lines.push(`  timeline.to(${focalVar}, { opacity: ${isZoneLast ? 0.12 : 0} }, ${JSON.stringify({ at: beatExitAt, duration: exitDur, ease: 'power2.inOut' })});`);
        }
      }

      const ruleVar = `${prefix}_rule`;
      lines.push(
        `  const ${ruleVar} = VectorPath.fromPoints(${JSON.stringify([{ x: -160, y: 0 }, { x: 160, y: 0 }])}, ${JSON.stringify({
          id: `${beat.id}_rule`,
          x: 0,
          y: 45,
          closed: false,
          stroke: zone.accentColor ?? PALETTE.inkMuted,
          strokeWidth: 2,
          opacity: initialOp,
          meta: commonMeta,
        })});`,
      );
      lines.push(`  ${grpVar}.add(${ruleVar});`);
      if (initialOp === 0) {
        lines.push(`  timeline.to(${ruleVar}, { opacity: 1 }, ${JSON.stringify({ at: beatEnter, duration: enterDur, ease: 'expo.out' })});`);
      }
      if (beatExitAt !== null) {
        lines.push(`  timeline.to(${ruleVar}, { opacity: ${isZoneLast ? 0.12 : 0} }, ${JSON.stringify({ at: beatExitAt, duration: exitDur, ease: 'power2.inOut' })});`);
      }

      const narVar = `${prefix}_nar`;
      const wrappedNar = wrapTextLines(beat.narration, 46, 4);
      lines.push(
        `  const ${narVar} = new TextNode({ ...${JSON.stringify({
          id: `${beat.id}_narration`,
          text: wrappedNar,
          x: 0,
          y: 185,
          fontSize: 28,
          fontFamily: 'sans',
          color: PALETTE.ink,
          align: 'center',
          verticalAlign: 'middle',
          opacity: initialOp,
          meta: commonMeta,
        })}, renderGate });`,
      );
      lines.push(`  ${grpVar}.add(${narVar});`);
      if (initialOp === 0) {
        lines.push(`  timeline.to(${narVar}, { opacity: 1 }, ${JSON.stringify({ at: beatEnter, duration: enterDur, ease: 'expo.out' })});`);
      }
      if (beatExitAt !== null) {
        lines.push(`  timeline.to(${narVar}, { opacity: ${isZoneLast ? 0.12 : 0} }, ${JSON.stringify({ at: beatExitAt, duration: exitDur, ease: 'power2.inOut' })});`);
      }
    }
  }

  lines.push('');
  lines.push(`  const journey = new CameraJourney(${JSON.stringify({
    dwellDriftAmp: blueprintCamera?.driftAmp ?? spatialOpts.dwellDriftAmp,
    dwellDriftSpeed: blueprintCamera?.driftSpeed ?? spatialOpts.dwellDriftSpeed,
    ease: spatialOpts.ease,
  })});`);
  lines.push(`  const waypointsData = ${JSON.stringify(resolvedWaypoints)};`);
  lines.push('  for (const wp of waypointsData) {');
  lines.push('    journey.addWaypoint(wp);');
  lines.push('  }');
  lines.push('  journey.schedule(timeline, camera);');
  lines.push('');

  if (useTransitionSeries && zoneGroupVars.length >= 2) {
    const requestedPreset = TRANSITION_PRESETS.includes(safeOpts.transitionPreset)
      ? safeOpts.transitionPreset
      : 'crossfade';
    const zoneSchedule = zoneGroupVars.map(({ grpVar, zone }) => {
      const firstB = beatById.get(zone.beatIds[0]);
      const lastB = beatById.get(zone.beatIds[zone.beatIds.length - 1]);
      const startSec = firstB?.start ?? 0;
      const endSec = lastB?.end ?? (startSec + 3);
      const startFrame = Math.max(0, Math.round(startSec * fps));
      const endFrame = Math.max(startFrame + 12, Math.round(endSec * fps));
      return {
        grpVar,
        startFrame,
        endFrame,
        rawDur: Math.max(12, endFrame - startFrame),
      };
    });

    const seriesStartFrame = zoneSchedule[0].startFrame;
    const overviewStartFrame = overviewWp
      ? Math.max(seriesStartFrame + 1, Math.round(overviewWp.at * fps))
      : null;

    const tsItems = [];
    let cumulativeEnd = seriesStartFrame;
    for (let i = 0; i < zoneSchedule.length; i++) {
      const item = zoneSchedule[i];
      if (i === 0) {
        cumulativeEnd = item.startFrame + item.rawDur;
        tsItems.push({
          grpVar: item.grpVar,
          durationInFrames: item.rawDur,
          transition: null,
        });
      } else {
        if (item.startFrame > cumulativeEnd) {
          const gapFrames = item.startFrame - cumulativeEnd;
          tsItems[i - 1].durationInFrames += gapFrames;
          cumulativeEnd += gapFrames;
        }
        const prevDur = tsItems[i - 1].durationInFrames;
        const transFrames = Math.min(18, prevDur, item.rawDur);
        const nextStart = cumulativeEnd - transFrames;
        const isLast = i === zoneSchedule.length - 1;
        let durFrames = Math.max(item.rawDur + transFrames, item.endFrame - nextStart);
        if (isLast) {
          if (overviewStartFrame !== null && nextStart + durFrames < overviewStartFrame) {
            durFrames = overviewStartFrame - nextStart;
          } else if (!overviewWp && nextStart + durFrames < durationInFrames) {
            durFrames = durationInFrames - nextStart;
          }
        }
        cumulativeEnd = nextStart + durFrames;
        tsItems.push({
          grpVar: item.grpVar,
          durationInFrames: durFrames,
          transition: { type: requestedPreset, durationInFrames: transFrames },
        });
      }
    }

    const seriesOptsParts = ['timeline'];
    if (seriesStartFrame > 0) {
      seriesOptsParts.push(`startFrame: ${seriesStartFrame}`);
    }
    if (overviewStartFrame !== null) {
      seriesOptsParts.push(`endFrame: ${overviewStartFrame}`);
    }

    lines.push('  if (typeof ctx.createTransitionSeries === \'function\') {');
    lines.push(`    const transitionSeries = ctx.createTransitionSeries({ ${seriesOptsParts.join(', ')} });`);
    for (const tsItem of tsItems) {
      if (!tsItem.transition) {
        lines.push(`    transitionSeries.add({ durationInFrames: ${tsItem.durationInFrames}, node: ${tsItem.grpVar} });`);
      } else {
        lines.push(
          `    transitionSeries.add({ durationInFrames: ${tsItem.durationInFrames}, node: ${tsItem.grpVar}, transition: ${JSON.stringify(tsItem.transition)} });`,
        );
      }
    }
    lines.push('  }');

    if (overviewWp) {
      const overviewRestoreAt = roundNum(overviewWp.at, 4);
      for (const { grpVar } of zoneGroupVars) {
        lines.push(`  timeline.set(${grpVar}, { visible: true }, { at: ${overviewRestoreAt} });`);
      }
    }
    lines.push('');
  }

  if (useChoreography) {
    lines.push('  timeline.choreograph(function* (c) {');
    lines.push('    for (const beat of brief.beats) {');
    lines.push('      yield c.marker(beat.id, { at: beat.start });');
    lines.push('      for (const cue of beat.sfx) {');
    lines.push('        yield c.sfx(cue, beat.start);');
    lines.push('      }');
    lines.push('    }');
    lines.push('  }, { at: 0, advance: false });');
  } else {
    lines.push('  for (const beat of brief.beats) {');
    lines.push('    timeline.addMarker(beat.id, beat.start);');
    lines.push('    for (const cue of beat.sfx) {');
    lines.push('      timeline.sfx(cue, beat.start);');
    lines.push('    }');
    lines.push('  }');
  }
  lines.push('');
  lines.push(`  const ruler = new TimelineRuler({ id: 'director_ruler', timeline, durationSec: ${roundNum(durationSec, 6)}, chapters: timeline.chapters });`);
  lines.push('  stage.addHud(ruler);');
  lines.push('}');
  lines.push('');
  lines.push('export function evaluate(_frame, _ctx) {}');
  lines.push('');
  lines.push('export default {');
  lines.push('  id,');
  lines.push('  width,');
  lines.push('  height,');
  lines.push('  fps,');
  lines.push('  durationInFrames,');
  lines.push('  defaultProps,');
  lines.push('  setup,');
  lines.push('  evaluate,');
  lines.push('};');
  lines.push('');

  return lines.join('\n').normalize('NFC');
}

function isNodeRuntime() {
  return typeof process !== 'undefined' && Boolean(process.versions?.node);
}

function selectAuditFrames(durationInFrames, explicitFrames, sampleCount = 5) {
  if (Array.isArray(explicitFrames) && explicitFrames.length > 0) {
    return [...new Set(explicitFrames)].sort((a, b) => a - b);
  }
  const total = Math.max(1, Math.floor(durationInFrames || 1));
  if (total <= sampleCount) {
    return Array.from({ length: total }, (_, i) => i);
  }
  const out = [];
  for (let i = 0; i < sampleCount; i++) {
    out.push(Math.round((i / (sampleCount - 1)) * (total - 1)));
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

function canonicalJson(val) {
  if (val === null || typeof val !== 'object') {
    return JSON.stringify(val);
  }
  if (Array.isArray(val)) {
    return `[${val.map(canonicalJson).join(',')}]`;
  }
  const keys = Object.keys(val).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(val[k])}`).join(',')}}`;
}

function computeBlueprintFingerprint(blueprint) {
  return deriveSeed(1337, canonicalJson(blueprint));
}

function buildV2RecommendedActions(violations = []) {
  const actions = [];
  const rules = new Set((violations || []).map((v) => v?.rule).filter(Boolean));
  if (rules.has('overlap')) actions.push('Increase zone gutterX/gutterY or split crowded beats across zones.');
  if (rules.has('clipping') || rules.has('safe-margin')) actions.push('Adjust camera overview padding or shorten focal copy.');
  if (rules.has('contrast')) actions.push('Use PALETTE.inkPure (#FFFFFF) or PALETTE.ink (#F5F5F7) foreground on #060608.');
  if (rules.has('negative-space')) actions.push('Dim secondary labels to opacity <= 0.12 during macro pullbacks.');
  if (rules.has('accent-budget')) actions.push('Limit simultaneous chromatic accents across visible zones to <= 2.');
  if (rules.has('visual-momentum')) actions.push('Inject subtle Camera driftAmp/driftSpeed or micro-push across holds > 4.0s.');
  if (actions.length === 0) actions.push('Inspect SpatialWorld blueprint geometry and audit report manually.');
  return actions;
}

async function evaluateDirectorV2Audit(currentBlueprint, sceneSource, storyboard, spatial, iteration, opts) {
  if (typeof opts.auditFn === 'function') {
    return opts.auditFn({
      blueprint: currentBlueprint,
      sceneSource,
      storyboard,
      brief: spatial.brief,
      spatialWorld: spatial.world,
      journey: spatial.journey,
      iteration,
      opts,
    });
  }

  const useGeometryOnly = opts.auditMode === 'geometry' || !isNodeRuntime();
  if (useGeometryOnly) {
    const moduleUrl = `data:text/javascript;charset=utf-8,${encodeURIComponent(sceneSource)}`;
    const mod = await import(moduleUrl);
    const sceneDef = mod.default && typeof mod.default === 'object' ? { ...mod.default, ...mod } : mod;
    const comp = new Composition(sceneDef);
    const ctx = await comp.setup(opts.inputProps ?? {});
    const frames = selectAuditFrames(comp.durationInFrames, opts.frames, opts.sampleCount ?? 5);
    const report = VisualAuditor.auditSceneGeometry(ctx.stage, ctx.timeline, frames, {
      evaluateFrame: (f) => comp.evaluate(f, ctx),
      spatialWorld: true,
      safeX: opts.safeX,
      safeY: opts.safeY,
      rulerHeight: opts.rulerHeight,
    });
    if (
      typeof VisualAuditor.auditVisualMomentum === 'function'
      && opts.checkMomentum !== false
      && report?.metrics?.maxStaticHoldSec === undefined
    ) {
      const mom = VisualAuditor.auditVisualMomentum(ctx.stage, ctx.timeline, {
        evaluateFrame: (f) => comp.evaluate(f, ctx),
        durationSec: spatial.durationSec,
      });
      if (mom && Array.isArray(mom.violations) && mom.violations.length > 0) {
        const mergedViolations = [...(report.violations || []), ...mom.violations];
        return {
          ...report,
          passed: mergedViolations.every((v) => v.severity !== 'error'),
          violations: mergedViolations,
          metrics: {
            ...(report.metrics || {}),
            maxStaticHoldSec: mom.maxStaticHoldSec ?? 0,
          },
        };
      }
    }
    return report;
  }

  const sceneObj = {
    id: currentBlueprint.id,
    width: currentBlueprint.width,
    height: currentBlueprint.height,
    fps: currentBlueprint.fps,
    durationInFrames: currentBlueprint.durationInFrames,
    moduleSource: sceneSource,
  };
  return VisualAuditor.runVisualAudit(sceneObj, {
    ...opts,
    spatialWorld: true,
    sceneSource,
  });
}

/**
 * Execute the full Director v2 Spatial World pipeline with closed-loop self-repair.
 */
export async function runDirectorV2Pipeline(briefOrJson, options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const maxIterations = opts.maxIterations ?? DEFAULT_REPAIR_OPTIONS.maxIterations;
  if (!Number.isInteger(maxIterations) || maxIterations < 1) {
    throw new RangeError(`maxIterations must be a finite integer >= 1, got ${maxIterations}`);
  }
  if (opts.auditFn !== undefined && opts.auditFn !== null && typeof opts.auditFn !== 'function') {
    throw new TypeError(`auditFn must be a function when provided, got ${typeof opts.auditFn}`);
  }

  const spatial = briefToSpatialWorld(briefOrJson, opts);
  const storyboard = briefToSpatialExcalidraw(spatial.brief, { ...opts, _spatial: spatial });
  let currentBlueprint = excalidrawToSceneSpec(storyboard, opts);
  currentBlueprint.brief = spatial.brief;
  currentBlueprint.spatialWorld = storyboard.appState.fremionSpatialWorld;
  currentBlueprint.camera = {
    ...(currentBlueprint.camera || {}),
    driftAmp: spatial.options.dwellDriftAmp,
    driftSpeed: spatial.options.dwellDriftSpeed,
  };

  let sceneSource = directorV2SceneModule(spatial.brief, {
    ...opts,
    _spatial: spatial,
    camera: currentBlueprint.camera,
    spatialWorld: currentBlueprint.spatialWorld,
  });

  if (opts.audit === false) {
    return {
      brief: spatial.brief,
      spatialWorld: spatial.world,
      journey: spatial.journey,
      zones: spatial.zones,
      waypoints: spatial.waypoints,
      mathMorphs: spatial.mathMorphs,
      storyboard,
      blueprint: currentBlueprint,
      sceneSource,
      auditReport: null,
      passed: true,
      escalated: false,
      iterations: 0,
      repairHistory: [],
      escalationReport: null,
    };
  }

  const selfRepair = opts.selfRepair !== false;
  if (!selfRepair) {
    const auditReport = await evaluateDirectorV2Audit(
      currentBlueprint,
      sceneSource,
      storyboard,
      spatial,
      0,
      opts,
    );
    return {
      brief: spatial.brief,
      spatialWorld: spatial.world,
      journey: spatial.journey,
      zones: spatial.zones,
      waypoints: spatial.waypoints,
      mathMorphs: spatial.mathMorphs,
      storyboard,
      blueprint: currentBlueprint,
      sceneSource,
      auditReport,
      passed: Boolean(auditReport?.passed),
      escalated: false,
      iterations: 1,
      repairHistory: [],
      escalationReport: null,
    };
  }

  const repairHistory = [];
  let auditReport = null;

  for (let iteration = 0; iteration < maxIterations; iteration++) {
    sceneSource = directorV2SceneModule(spatial.brief, {
      ...opts,
      _spatial: spatial,
      camera: currentBlueprint.camera,
      spatialWorld: currentBlueprint.spatialWorld,
    });

    const prevFingerprint = computeBlueprintFingerprint(currentBlueprint);
    auditReport = await evaluateDirectorV2Audit(
      currentBlueprint,
      sceneSource,
      storyboard,
      spatial,
      iteration,
      opts,
    );

    if (repairHistory.length > 0) {
      repairHistory[repairHistory.length - 1].passedAfter = Boolean(auditReport?.passed);
    }

    if (auditReport?.passed) {
      return {
        brief: spatial.brief,
        spatialWorld: spatial.world,
        journey: spatial.journey,
        zones: spatial.zones,
        waypoints: spatial.waypoints,
        mathMorphs: spatial.mathMorphs,
        storyboard,
        blueprint: currentBlueprint,
        sceneSource,
        auditReport,
        passed: true,
        escalated: false,
        iterations: iteration + 1,
        repairHistory,
        escalationReport: null,
      };
    }

    if (iteration === maxIterations - 1) {
      const remainingViolations = auditReport?.violations ?? [];
      return {
        brief: spatial.brief,
        spatialWorld: spatial.world,
        journey: spatial.journey,
        zones: spatial.zones,
        waypoints: spatial.waypoints,
        mathMorphs: spatial.mathMorphs,
        storyboard,
        blueprint: currentBlueprint,
        sceneSource,
        auditReport,
        passed: false,
        escalated: true,
        iterations: iteration + 1,
        repairHistory,
        escalationReport: {
          reason: 'max-iterations-exceeded',
          iterationsRun: iteration + 1,
          maxIterations,
          remainingViolations,
          recommendedActions: buildV2RecommendedActions(remainingViolations),
        },
      };
    }

    const nextBlueprint = repairSceneBlueprint(currentBlueprint, auditReport, opts);
    const nextFingerprint = computeBlueprintFingerprint(nextBlueprint);

    const historyEntry = {
      iteration,
      violationsBefore: auditReport?.violations ?? [],
      adjustments: [...new Set((auditReport?.violations ?? []).map((v) => v?.rule).filter(Boolean))],
      passedAfter: false,
      fingerprint: nextFingerprint,
    };
    repairHistory.push(historyEntry);
    if (typeof opts.onRepairIteration === 'function') {
      opts.onRepairIteration(historyEntry);
    }

    if (nextFingerprint === prevFingerprint) {
      const remainingViolations = auditReport?.violations ?? [];
      return {
        brief: spatial.brief,
        spatialWorld: spatial.world,
        journey: spatial.journey,
        zones: spatial.zones,
        waypoints: spatial.waypoints,
        mathMorphs: spatial.mathMorphs,
        storyboard,
        blueprint: currentBlueprint,
        sceneSource,
        auditReport,
        passed: false,
        escalated: true,
        iterations: iteration + 1,
        repairHistory,
        escalationReport: {
          reason: 'no-op-repair-stalled',
          iterationsRun: iteration + 1,
          maxIterations,
          remainingViolations,
          recommendedActions: buildV2RecommendedActions(remainingViolations),
        },
      };
    }

    currentBlueprint = nextBlueprint;
  }

  const remainingViolations = auditReport?.violations ?? [];
  return {
    brief: spatial.brief,
    spatialWorld: spatial.world,
    journey: spatial.journey,
    zones: spatial.zones,
    waypoints: spatial.waypoints,
    mathMorphs: spatial.mathMorphs,
    storyboard,
    blueprint: currentBlueprint,
    sceneSource,
    auditReport,
    passed: false,
    escalated: true,
    iterations: maxIterations,
    repairHistory,
    escalationReport: {
      reason: 'max-iterations-exceeded',
      iterationsRun: maxIterations,
      maxIterations,
      remainingViolations,
      recommendedActions: buildV2RecommendedActions(remainingViolations),
    },
  };
}

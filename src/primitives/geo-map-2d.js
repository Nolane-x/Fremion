/**
 * Browser-Safe GeoMap2D v2 Primitive (Wave 3 History & Documentary + Wave 7 Cinema Cartography / ADR-028)
 * - Offline TopoJSON v1, GeoJSON (FeatureCollection/Feature/Polygon/MultiPolygon/LineString/Point/GeometryCollection),
 *   regional JSON, and SVG maps
 * - Loudly rejects remote http(s)/ws(s)/ftp:// URLs (strict zero-network guarantee)
 * - Dual Node (process.getBuiltinModule) + Browser (fetch) + data: URL offline loader with RenderGate barrier
 * - 5 Canonical Projections: Equirectangular, Mercator, Natural Earth I, Equal Earth, and 3D Rotating Orthographic Globe
 * - Curved Graticules, Globe/Map Boundary Rims, True Polygon Holes (`evenodd`), & Antimeridian Ring Safety
 * - Bounded LRU Viewport Cache (`<= 4` viewports) + Fast Polyline / `Path2D` Coastline Renderer
 * - Zoomed Editorial Inset Map Panels (`insets` + `createVietnamSovereigntyInsets()` for Hoàng Sa & Trường Sa)
 * - Choropleth `featureStyles`, Pole-of-Inaccessibility Visual-Centroid Labels & Greedy AABB Collision Avoidance
 * - Opt-in Cartographic Chrome (`showScaleBar`, `showCompassRose`, `showGraticuleLabels`)
 * - Deterministic Seek-Invariant `flyTo()`, `rotateGlobe()`, `animateRoute()`, & `AudioEventGraph` SFX cues
 */

import { Node } from '../core/node.js';
import { PALETTE, LAYOUT } from '../core/palette.js';
import { clamp, lerp, resolveEasing } from '../core/easing.js';
import { VectorPath, parseSvgPath, cubicPointAt } from './vector-path.js';
import { normalizeNfc, resolveFontFamily } from './text-node.js';
import { parseSvgDimensions } from './archival-media.js';
import { isTopoJson, decodeTopoJson } from './geo-topo.js';
import {
  MAP_PROJECTIONS,
  DEFAULT_GEO_BOUNDS,
  MERC_MAX_LAT,
  wrapLonDeg,
  mercatorPsi,
  validateGeoBounds,
  validateProjectionOpts,
  naturalEarthForwardRaw,
  equalEarthForwardRaw,
  computePseudoCylTransform,
  orthographicUnitVec,
  getOrthographicRadius,
  projectGeoCoord,
  unprojectGeoCoord,
  clipOrthographicPolyline,
  clipOrthographicRing,
  buildProjectionBoundary,
  haversineDistanceKm,
} from './geo-projections.js';
import { resolveFoleyPreset } from '../audio/foley.js';

export {
  MAP_PROJECTIONS,
  DEFAULT_GEO_BOUNDS,
  projectGeoCoord,
  unprojectGeoCoord,
  haversineDistanceKm,
};

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const DEFAULT_MAX_VIEWPORT_CACHE = 4;

const SCALE_BAR_NICE_KM = Object.freeze([
  0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000,
]);

const VALID_INSET_POSITIONS = Object.freeze([
  'top-left',
  'top-right',
  'bottom-left',
  'bottom-right',
]);

const INSET_PROJECTIONS = Object.freeze([
  'mercator',
  'equirectangular',
]);

function finiteOr(val, fallback) {
  if (val === undefined || val === null || val === '') return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function isFeatureKeyTarget(target) {
  return typeof target === 'string'
    || (Array.isArray(target) && target.length > 0 && target.every((x) => typeof x === 'string'));
}

function normZero(v) {
  return Object.is(v, -0) || v === 0 ? 0 : v;
}

function isRemoteUrl(src) {
  if (typeof src !== 'string') return false;
  const s = src.trim();
  return /^(?:https?|wss?|ftp):\/\//i.test(s) || s.startsWith('//');
}

function readLonLat(pt) {
  if (Array.isArray(pt) && pt.length >= 2) {
    const lon = Number(pt[0]);
    const lat = Number(pt[1]);
    if (Number.isFinite(lon) && Number.isFinite(lat)) return { lon, lat };
  } else if (pt && typeof pt === 'object') {
    const lon = Number(pt.lon ?? pt.lng ?? pt.x);
    const lat = Number(pt.lat ?? pt.y);
    if (Number.isFinite(lon) && Number.isFinite(lat)) return { lon, lat };
  }
  throw new RangeError(`Invalid geographic point: ${JSON.stringify(pt)}`);
}

function toUnitSphereVec(lonDeg, latDeg) {
  const lam = lonDeg * DEG2RAD;
  const phi = latDeg * DEG2RAD;
  const cosPhi = Math.cos(phi);
  return {
    x: cosPhi * Math.cos(lam),
    y: cosPhi * Math.sin(lam),
    z: Math.sin(phi),
  };
}

function normalizeVec3(v) {
  const len = Math.hypot(v.x, v.y, v.z);
  if (len <= 1e-12) return { x: 1, y: 0, z: 0 };
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

/**
 * Compute great-circle waypoints between p0 and p1 via Spherical SLERP.
 * Handles coincident and antipodal pairs with zero NaNs and unit-sphere invariance.
 */
export function greatCircleWaypoints(p0, p1, segments = 24) {
  const a = readLonLat(p0);
  const b = readLonLat(p1);
  if (!Number.isFinite(segments) || segments < 1) {
    throw new RangeError(`greatCircleWaypoints segments must be >= 1, got ${segments}`);
  }
  const n = Math.max(1, Math.floor(segments));
  const u0 = toUnitSphereVec(a.lon, a.lat);
  const u1 = toUnitSphereVec(b.lon, b.lat);

  const dot = clamp(u0.x * u1.x + u0.y * u1.y + u0.z * u1.z, -1, 1);
  const omega = Math.acos(dot);

  let antiAxis = null;
  if (Math.PI - omega < 1e-6) {
    const ref = Math.abs(u0.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
    antiAxis = normalizeVec3({
      x: u0.y * ref.z - u0.z * ref.y,
      y: u0.z * ref.x - u0.x * ref.z,
      z: u0.x * ref.y - u0.y * ref.x,
    });
  }

  const sinOmega = Math.sin(omega);
  const out = new Array(n + 1);

  for (let i = 0; i <= n; i++) {
    const t = i / n;
    let u;
    if (omega < 1e-6) {
      u = normalizeVec3({
        x: lerp(u0.x, u1.x, t),
        y: lerp(u0.y, u1.y, t),
        z: lerp(u0.z, u1.z, t),
      });
    } else if (antiAxis) {
      const c = Math.cos(t * Math.PI);
      const s = Math.sin(t * Math.PI);
      u = normalizeVec3({
        x: c * u0.x + s * antiAxis.x,
        y: c * u0.y + s * antiAxis.y,
        z: c * u0.z + s * antiAxis.z,
      });
    } else {
      const w0 = Math.sin((1 - t) * omega) / sinOmega;
      const w1 = Math.sin(t * omega) / sinOmega;
      u = normalizeVec3({
        x: w0 * u0.x + w1 * u1.x,
        y: w0 * u0.y + w1 * u1.y,
        z: w0 * u0.z + w1 * u1.z,
      });
    }
    const lon = Math.atan2(u.y, u.x) * RAD2DEG;
    const lat = Math.asin(clamp(u.z, -1, 1)) * RAD2DEG;
    out[i] = { lon: normZero(lon), lat: normZero(lat) };
  }
  return out;
}

/**
 * Split an open sequence of { lon, lat } points at seam jumps (|dRelLon| > 180 around `centerLon`)
 * so strokes never wrap horizontally across the entire map viewport.
 */
function splitAntimeridianPoints(points, centerLon = 0) {
  if (!Array.isArray(points) || points.length === 0) return [];
  const toRel = (lon) => (centerLon === 0 ? lon : wrapLonDeg(lon - centerLon));
  const lonPos = centerLon === 0 ? 180 : centerLon + 180 - 1e-6;
  const lonNeg = centerLon === 0 ? -180 : centerLon - 180 + 1e-6;

  const subpaths = [];
  let current = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const prevRel = toRel(prev.lon);
    const currRel = toRel(curr.lon);
    const dRel = currRel - prevRel;
    if (Math.abs(dRel) > 180) {
      if (dRel < -180) {
        // Crossing eastward across +180 -> -180 in relative longitude
        const d1 = 180 - prevRel;
        const d2 = currRel + 180;
        const t = (d1 + d2) > 1e-12 ? clamp(d1 / (d1 + d2), 0, 1) : 0.5;
        const latCross = lerp(prev.lat, curr.lat, t);
        current.push({ lon: lonPos, lat: latCross });
        if (current.length > 0) subpaths.push(current);
        current = [{ lon: lonNeg, lat: latCross }, curr];
      } else {
        // Crossing westward across -180 -> +180 in relative longitude
        const d1 = prevRel + 180;
        const d2 = 180 - currRel;
        const t = (d1 + d2) > 1e-12 ? clamp(d1 / (d1 + d2), 0, 1) : 0.5;
        const latCross = lerp(prev.lat, curr.lat, t);
        current.push({ lon: lonNeg, lat: latCross });
        if (current.length > 0) subpaths.push(current);
        current = [{ lon: lonPos, lat: latCross }, curr];
      }
    } else {
      current.push(curr);
    }
  }
  if (current.length > 0) subpaths.push(current);
  return subpaths;
}

/**
 * Split a closed polygon ring at seam crossings (|dRelLon| > 180 around `centerLon`, including exact ±180° polar edges)
 * by interpolating the crossing latitude at `centerLon ± 180°`, producing closed sub-rings with zero cross-viewport chords.
 */
function splitAntimeridianRing(ring, centerLon = 0) {
  if (!Array.isArray(ring) || ring.length < 3) return [];
  const toRel = (lon) => (centerLon === 0 ? lon : wrapLonDeg(lon - centerLon));
  const lonPos = centerLon === 0 ? 180 : centerLon + 180 - 1e-6;
  const lonNeg = centerLon === 0 ? -180 : centerLon - 180 + 1e-6;

  const isSeamCrossing = (a, b) => {
    const aRel = toRel(a.lon);
    const bRel = toRel(b.lon);
    const dRel = bRel - aRel;
    if (Math.abs(dRel) > 180) return dRel;
    if (centerLon !== 0 && Math.abs(dRel) >= 180 - 1e-9) {
      const geoDLon = b.lon - a.lon;
      if (geoDLon * dRel < -1e-9) return dRel;
    }
    return 0;
  };

  // Fast path: zero seam jumps (true for pre-split Natural Earth TopoJSON when centerLon === 0!)
  let hasJump = false;
  for (let i = 1; i < ring.length; i++) {
    if (isSeamCrossing(ring[i - 1], ring[i]) !== 0) {
      hasJump = true;
      break;
    }
  }
  if (!hasJump && isSeamCrossing(ring[ring.length - 1], ring[0]) !== 0) {
    hasJump = true;
  }
  if (!hasJump) return [ring];

  // Normalize closing vertex
  const pts = ring.slice();
  const first = pts[0];
  const last = pts[pts.length - 1];
  if (Math.abs(first.lon - last.lon) > 1e-9 || Math.abs(first.lat - last.lat) > 1e-9) {
    pts.push(first);
  }

  const chains = [];
  let current = [pts[0]];

  const flushChain = () => {
    if (current.length >= 2) {
      chains.push(current);
    }
    current = [];
  };

  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const dRel = isSeamCrossing(a, b);
    if (dRel !== 0) {
      const aRel = toRel(a.lon);
      const bRel = toRel(b.lon);
      if (dRel < 0) {
        // Eastward crossing: +180 -> -180 in relative longitude
        const d1 = 180 - aRel;
        const d2 = bRel + 180;
        const t = (d1 + d2) > 1e-12 ? clamp(d1 / (d1 + d2), 0, 1) : 0.5;
        const latCross = lerp(a.lat, b.lat, t);
        current.push({ lon: lonPos, lat: latCross });
        flushChain();
        current = [{ lon: lonNeg, lat: latCross }, b];
      } else {
        // Westward crossing: -180 -> +180 in relative longitude
        const d1 = aRel + 180;
        const d2 = 180 - bRel;
        const t = (d1 + d2) > 1e-12 ? clamp(d1 / (d1 + d2), 0, 1) : 0.5;
        const latCross = lerp(a.lat, b.lat, t);
        current.push({ lon: lonNeg, lat: latCross });
        flushChain();
        current = [{ lon: lonPos, lat: latCross }, b];
      }
    } else {
      current.push(b);
    }
  }
  flushChain();

  // Merge wrapped first and last chains at pts[0] so every resulting chain closes on the same seam edge
  if (chains.length >= 2) {
    const head = chains[0];
    const tail = chains[chains.length - 1];
    const hs = head[0];
    const te = tail[tail.length - 1];
    if (Math.abs(toRel(hs.lon) - toRel(te.lon)) < 1e-5 && Math.abs(hs.lat - te.lat) < 1e-6) {
      const merged = tail.slice(0, -1).concat(head);
      chains.splice(0, 1, merged);
      chains.pop();
    }
  }

  return chains.filter((c) => c.length >= 3);
}

/**
 * Convert projected 2D points P_0..P_m into Catmull-Rom cubic Bezier segments.
 */
function catmullRomToCubicSegments(pts) {
  if (!Array.isArray(pts) || pts.length < 2) return [];
  const segments = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const pPrev = i > 0 ? pts[i - 1] : pts[0];
    const p0 = pts[i];
    const p1 = pts[i + 1];
    const pNext = i + 2 < pts.length ? pts[i + 2] : pts[pts.length - 1];
    const c1 = {
      x: p0.x + (p1.x - pPrev.x) / 6,
      y: p0.y + (p1.y - pPrev.y) / 6,
    };
    const c2 = {
      x: p1.x - (pNext.x - p0.x) / 6,
      y: p1.y - (pNext.y - p0.y) / 6,
    };
    segments.push([
      { x: p0.x, y: p0.y },
      c1,
      c2,
      { x: p1.x, y: p1.y },
    ]);
  }
  return segments;
}

function lineSeg(a, b) {
  return [
    { x: a.x, y: a.y },
    { x: lerp(a.x, b.x, 1 / 3), y: lerp(a.y, b.y, 1 / 3) },
    { x: lerp(a.x, b.x, 2 / 3), y: lerp(a.y, b.y, 2 / 3) },
    { x: b.x, y: b.y },
  ];
}

/**
 * Compute shoelace signed area of a 2D ring `Array<{x, y}>`.
 */
function ringSignedArea(ring) {
  if (!Array.isArray(ring) || ring.length < 3) return 0;
  let area = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    area += (ring[j].x + ring[i].x) * (ring[j].y - ring[i].y);
  }
  return area * 0.5;
}

function pointToSegDistSq(px, py, ax, ay, bx, by) {
  let x = ax;
  let y = ay;
  let dx = bx - x;
  let dy = by - y;
  if (dx !== 0 || dy !== 0) {
    const t = ((px - x) * dx + (py - y) * dy) / (dx * dx + dy * dy);
    if (t > 1) {
      x = bx;
      y = by;
    } else if (t > 0) {
      x += dx * t;
      y += dy * t;
    }
  }
  dx = px - x;
  dy = py - y;
  return dx * dx + dy * dy;
}

/**
 * Signed Euclidean distance from `(px, py)` to polygon `rings` (`rings[0]` outer, `rings[1..]` holes).
 * Positive if strictly inside (`evenodd`), negative if outside or inside a hole.
 */
function pointToPolygonSignedDist(px, py, rings) {
  let inside = false;
  let minDistSq = Infinity;
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    if (!Array.isArray(ring) || ring.length < 3) continue;
    for (let i = 0, len = ring.length, j = len - 1; i < len; j = i++) {
      const a = ring[i];
      const b = ring[j];
      if ((a.y > py) !== (b.y > py) && (px < ((b.x - a.x) * (py - a.y)) / (b.y - a.y) + a.x)) {
        inside = !inside;
      }
      const dSq = pointToSegDistSq(px, py, a.x, a.y, b.x, b.y);
      if (dSq < minDistSq) minDistSq = dSq;
    }
  }
  const d = minDistSq === Infinity ? 0 : Math.sqrt(minDistSq);
  return inside ? d : -d;
}

/**
 * Deterministic Pole-of-Inaccessibility (quadtree interior visual centroid) for a 2D polygon
 * (`rings = [outerRing, ...holeRings]`). Guarantees the returned `{ x, y, distance }` lies
 * strictly inside C-shaped, S-shaped, or holed polygons (never in water/enclaves).
 */
export function computePolygonVisualCentroid(rings, precision = 1.0) {
  if (!Array.isArray(rings) || rings.length === 0 || !Array.isArray(rings[0]) || rings[0].length < 3) {
    return null;
  }
  const outer = rings[0];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < outer.length; i++) {
    const p = outer[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  const width = maxX - minX;
  const height = maxY - minY;
  const cellSize = Math.min(width, height);
  if (!Number.isFinite(cellSize) || cellSize <= 1e-9) {
    return {
      x: normZero(Number.isFinite(minX) ? minX : 0),
      y: normZero(Number.isFinite(minY) ? minY : 0),
      distance: 0,
    };
  }

  const makeCell = (x, y, h) => {
    const d = pointToPolygonSignedDist(x, y, rings);
    return { x, y, h, d, max: d + h * Math.SQRT2 };
  };

  // Centroid of outer ring as initial candidate
  let area2 = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0, len = outer.length, j = len - 1; i < len; j = i++) {
    const a = outer[i];
    const b = outer[j];
    const f = a.x * b.y - b.x * a.y;
    cx += (a.x + b.x) * f;
    cy += (a.y + b.y) * f;
    area2 += f * 3;
  }
  let bestCell = Math.abs(area2) > 1e-9
    ? makeCell(cx / area2, cy / area2, 0)
    : makeCell(minX + width * 0.5, minY + height * 0.5, 0);

  const bboxCell = makeCell(minX + width * 0.5, minY + height * 0.5, 0);
  if (bboxCell.d > bestCell.d) bestCell = bboxCell;

  // Deterministic max-heap keyed by cell.max (tie-broken by y, x)
  const heap = [];
  const higher = (a, b) => (a.max !== b.max ? a.max > b.max : (a.y !== b.y ? a.y < b.y : a.x < b.x));
  const heapPush = (item) => {
    heap.push(item);
    let idx = heap.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (!higher(heap[idx], heap[parent])) break;
      const tmp = heap[idx];
      heap[idx] = heap[parent];
      heap[parent] = tmp;
      idx = parent;
    }
  };
  const heapPop = () => {
    if (heap.length === 0) return null;
    const top = heap[0];
    const end = heap.pop();
    if (heap.length > 0) {
      heap[0] = end;
      let idx = 0;
      const len = heap.length;
      while (true) {
        const l = (idx << 1) + 1;
        const r = l + 1;
        let largest = idx;
        if (l < len && higher(heap[l], heap[largest])) largest = l;
        if (r < len && higher(heap[r], heap[largest])) largest = r;
        if (largest === idx) break;
        const tmp = heap[idx];
        heap[idx] = heap[largest];
        heap[largest] = tmp;
        idx = largest;
      }
    }
    return top;
  };

  const maxCols = 16;
  const stepX = Math.max(cellSize, width / maxCols);
  const stepY = Math.max(cellSize, height / maxCols);
  const initStep = Math.max(stepX, stepY);
  if (!Number.isFinite(initStep) || initStep <= 1e-9) {
    return {
      x: normZero(bestCell.x),
      y: normZero(bestCell.y),
      distance: normZero(bestCell.d),
    };
  }
  const h = initStep * 0.5;

  for (let x = minX; x < maxX; x += initStep) {
    for (let y = minY; y < maxY; y += initStep) {
      heapPush(makeCell(x + h, y + h, h));
    }
  }

  const tol = Math.max(1e-4, Number.isFinite(precision) ? precision : 1.0);
  let iter = 0;
  const maxIter = 128;

  while (heap.length > 0 && iter < maxIter) {
    iter++;
    const cell = heapPop();
    if (cell.d > bestCell.d) bestCell = cell;
    if (cell.max - bestCell.d <= tol) continue;

    const nh = cell.h * 0.5;
    if (nh <= 1e-6) continue;
    heapPush(makeCell(cell.x - nh, cell.y - nh, nh));
    heapPush(makeCell(cell.x + nh, cell.y - nh, nh));
    heapPush(makeCell(cell.x - nh, cell.y + nh, nh));
    heapPush(makeCell(cell.x + nh, cell.y + nh, nh));
  }

  return {
    x: normZero(bestCell.x),
    y: normZero(bestCell.y),
    distance: normZero(bestCell.d),
  };
}

/**
 * Create ready-to-use editorial Obsidian zoomed inset specs for Vietnam's
 * Quần đảo Hoàng Sa and Quần đảo Trường Sa archipelagos.
 */
export function createVietnamSovereigntyInsets(opts = {}) {
  const cfg = opts && typeof opts === 'object' ? opts : {};
  const sharedW = Math.max(120, finiteOr(cfg.width, 236));
  const hsWidth = Math.max(120, finiteOr(cfg.hoangSaWidth, sharedW));
  const hsHeight = Math.max(100, finiteOr(cfg.hoangSaHeight, finiteOr(cfg.height, 184)));
  const tsWidth = Math.max(120, finiteOr(cfg.truongSaWidth, sharedW));
  const tsHeight = Math.max(110, finiteOr(cfg.truongSaHeight, finiteOr(cfg.height, 216)));

  const margin = Math.max(4, finiteOr(cfg.margin, 16));
  const connector = cfg.connector !== undefined ? cfg.connector : true;
  const showIslandLabels = cfg.showIslandLabels !== false;
  const graticule = cfg.graticule !== false;
  const borderColor = cfg.borderColor ?? null;
  const bgColor = cfg.bgColor ?? '#0A0B0F';
  const highlightStroke = cfg.highlightStroke ?? null;
  const archipelagoStroke = cfg.archipelagoStroke ?? null;

  return [
    {
      id: 'inset_hoang_sa',
      archipelago: 'hoang_sa',
      title: 'Quần đảo Hoàng Sa'.normalize('NFC'),
      badge: "16°30'N · 112°E",
      bounds: { minLon: 110.9, maxLon: 113.1, minLat: 15.55, maxLat: 17.35 },
      projection: 'mercator',
      position: cfg.hoangSaPosition ?? 'top-right',
      width: hsWidth,
      height: hsHeight,
      margin,
      layers: ['archipelago', 'island'],
      showArchipelagoBounds: false,
      showArchipelagoLabels: false,
      showIslandLabels,
      maxIslandLabels: cfg.maxIslandLabels ?? 6,
      islandLabelIds: [
        'vn_hs_phu_lam',
        'vn_hs_hoang_sa',
        'vn_hs_tri_ton',
        'vn_hs_linh_con',
        'vn_hs_quang_hoa',
        'vn_hs_bach_quy',
        'vn_hs_da_bac',
        'vn_hs_dao_cay',
      ],
      graticule,
      graticuleStep: 0.5,
      connector,
      borderColor,
      bgColor,
      highlightStroke,
      archipelagoStroke,
    },
    {
      id: 'inset_truong_sa',
      archipelago: 'truong_sa',
      title: 'Quần đảo Trường Sa'.normalize('NFC'),
      badge: "9°30'N · 113°30'E",
      bounds: { minLon: 111.1, maxLon: 115.4, minLat: 7.45, maxLat: 11.95 },
      projection: 'mercator',
      position: cfg.truongSaPosition ?? 'bottom-right',
      width: tsWidth,
      height: tsHeight,
      margin,
      layers: ['archipelago', 'island'],
      showArchipelagoBounds: false,
      showArchipelagoLabels: false,
      showIslandLabels,
      maxIslandLabels: cfg.maxIslandLabels ?? 7,
      islandLabelIds: [
        'vn_ts_truong_sa_lon',
        'vn_ts_song_tu_tay',
        'vn_ts_nam_yet',
        'vn_ts_sinh_ton',
        'vn_ts_an_bang',
        'vn_ts_son_ca',
        'vn_ts_phan_vinh',
        'vn_ts_tien_nu',
      ],
      graticule,
      graticuleStep: 1,
      connector,
      borderColor,
      bgColor,
      highlightStroke,
      archipelagoStroke,
    },
  ];
}

function decodeDataUrlText(src) {
  const comma = src.indexOf(',');
  if (comma === -1) {
    throw new Error('GeoMap2D invalid data: URL (missing comma)');
  }
  const header = src.slice(0, comma).toLowerCase();
  const payload = src.slice(comma + 1);
  if (header.includes(';base64')) {
    if (typeof globalThis.Buffer === 'function') {
      return globalThis.Buffer.from(payload, 'base64').toString('utf8');
    }
    if (typeof atob === 'function') {
      const bin = atob(payload);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return typeof TextDecoder === 'function'
        ? new TextDecoder('utf-8').decode(bytes)
        : bin;
    }
    throw new Error('GeoMap2D cannot decode base64 data: URL in this runtime');
  }
  try {
    return decodeURIComponent(payload);
  } catch {
    return payload;
  }
}

function parseSvgAttr(attrs, name) {
  const re = new RegExp(`\\b${name}\\s*=\\s*(['"])(.*?)\\1`, 'i');
  const m = attrs.match(re);
  return m ? m[2] : null;
}

function parseSvgPointsToD(pointsStr, close = false) {
  const nums = String(pointsStr ?? '').trim().split(/[\s,]+/).map(Number).filter(Number.isFinite);
  if (nums.length < 4) return '';
  const parts = [`M ${nums[0]} ${nums[1]}`];
  for (let i = 2; i + 1 < nums.length; i += 2) {
    parts.push(`L ${nums[i]} ${nums[i + 1]}`);
  }
  if (close) parts.push('Z');
  return parts.join(' ');
}

function parseSvgMapText(svgText) {
  const svgTag = svgText.match(/<svg\b([^>]*)>/i);
  if (!svgTag) {
    throw new Error('GeoMap2D invalid SVG map: missing <svg> root');
  }
  const attrs = svgTag[1];
  let vbX = 0;
  let vbY = 0;
  const dims = parseSvgDimensions(svgText) || { width: 1000, height: 500 };
  let vbW = dims.width;
  let vbH = dims.height;

  const vbMatch = attrs.match(/\bviewBox\s*=\s*(['"])(.*?)\1/i);
  if (vbMatch) {
    const parts = vbMatch[2].trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0) {
      [vbX, vbY, vbW, vbH] = parts;
    }
  }

  const features = [];
  const elemRe = /<(path|polygon|polyline)\b([^>]*?)\s*\/?>(?:<\/\1>)?/gi;
  let match;
  let seq = 0;
  while ((match = elemRe.exec(svgText)) !== null) {
    const tag = match[1].toLowerCase();
    const elemAttrs = match[2];
    const id = normalizeNfc(parseSvgAttr(elemAttrs, 'id') ?? `svg_${seq++}`);
    const name = normalizeNfc(parseSvgAttr(elemAttrs, 'data-name') ?? parseSvgAttr(elemAttrs, 'name') ?? id);
    let d = '';
    if (tag === 'path') {
      d = parseSvgAttr(elemAttrs, 'd') ?? '';
    } else {
      const pts = parseSvgAttr(elemAttrs, 'points') ?? '';
      d = parseSvgPointsToD(pts, tag === 'polygon');
    }
    if (!d.trim()) continue;
    const parsed = parseSvgPath(d);
    if (parsed.segments.length === 0) continue;
    features.push({
      kind: 'svg',
      id,
      code: id,
      name,
      region: '',
      viewBox: { x: vbX, y: vbY, width: vbW, height: vbH },
      segments: parsed.segments,
      subpathBreaks: parsed.subpathBreaks,
      closedSubpaths: parsed.closedSubpaths,
    });
  }

  if (features.length === 0) {
    throw new Error('GeoMap2D SVG map contains no valid <path>, <polygon>, or <polyline> elements');
  }
  return features;
}

function normalizeRingCoords(ring) {
  if (!Array.isArray(ring) || ring.length < 3) {
    throw new Error('GeoMap2D polygon ring must have at least 3 coordinate pairs');
  }
  return ring.map(readLonLat);
}

function normalizeLineCoords(line) {
  if (!Array.isArray(line) || line.length < 2) {
    throw new Error('GeoMap2D line must have at least 2 coordinate pairs');
  }
  return line.map(readLonLat);
}

function normalizeSovereigntyBounds(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const minLon = Number(raw.minLon);
  const maxLon = Number(raw.maxLon);
  const minLat = Number(raw.minLat);
  const maxLat = Number(raw.maxLat);
  if (
    !Number.isFinite(minLon) || !Number.isFinite(maxLon)
    || !Number.isFinite(minLat) || !Number.isFinite(maxLat)
    || maxLon <= minLon || maxLat <= minLat
  ) {
    return null;
  }
  return { minLon, maxLon, minLat, maxLat };
}

function normalizeEmbeddedArchipelagos(rawList) {
  if (!Array.isArray(rawList) || rawList.length === 0) return null;
  const out = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const archipelago = normalizeNfc(String(item.archipelago ?? item.id ?? '')).toLowerCase();
    const name = normalizeNfc(String(item.name ?? ''));
    const nameVi = normalizeNfc(String(item.nameVi ?? name));
    const parentCode = normalizeNfc(String(item.parentCode ?? ''));
    const sovereigntyBounds = normalizeSovereigntyBounds(item.sovereigntyBounds);
    const islands = Array.isArray(item.islands)
      ? item.islands.map((pt) => readLonLat(pt))
      : [];
    if (islands.length === 0) continue;
    out.push({ archipelago, name, nameVi, parentCode, sovereigntyBounds, islands });
  }
  return out.length > 0 ? out : null;
}

function normalizeGeoFeature(feat, fallbackIdx = 0) {
  if (!feat || typeof feat !== 'object') {
    throw new Error('GeoMap2D invalid GeoJSON feature');
  }
  const props = feat.properties && typeof feat.properties === 'object' ? feat.properties : {};
  const rawId = feat.id ?? props.id ?? props.code ?? props.name ?? `region_${fallbackIdx}`;
  const id = normalizeNfc(String(rawId));
  const name = normalizeNfc(String(props.name ?? id));
  const nameVi = normalizeNfc(String(props.nameVi ?? ''));
  const code = normalizeNfc(String(props.code ?? ''));
  const parentCode = normalizeNfc(String(props.parentCode ?? ''));
  const region = normalizeNfc(String(props.region ?? ''));
  const layer = normalizeNfc(String(props.layer ?? ''));
  const archipelago = normalizeNfc(String(props.archipelago ?? ''));
  const archipelagoLabel = normalizeNfc(String(props.archipelagoLabel ?? ''));
  const sovereigntyBounds = normalizeSovereigntyBounds(props.sovereigntyBounds);
  const archipelagos = normalizeEmbeddedArchipelagos(props.archipelagos);

  const baseMeta = {
    kind: 'geo',
    id,
    code,
    parentCode,
    name,
    nameVi,
    region,
    layer,
    archipelago,
    archipelagoLabel,
    sovereigntyBounds,
    archipelagos,
  };

  if (feat.type === 'Feature' && feat.geometry === null) {
    return null;
  }
  const geom = feat.type === 'Feature' ? feat.geometry : feat;
  if (!geom || typeof geom !== 'object' || !geom.type) {
    throw new Error(`GeoMap2D feature "${id}" missing geometry`);
  }

  if (geom.type === 'Polygon') {
    if (!Array.isArray(geom.coordinates) || geom.coordinates.length === 0) {
      throw new Error(`GeoMap2D Polygon "${id}" has empty coordinates`);
    }
    const polygons = [geom.coordinates.map(normalizeRingCoords)];
    return { ...baseMeta, geometryType: 'Polygon', polygons };
  }
  if (geom.type === 'MultiPolygon') {
    if (!Array.isArray(geom.coordinates) || geom.coordinates.length === 0) {
      throw new Error(`GeoMap2D MultiPolygon "${id}" has empty coordinates`);
    }
    const polygons = geom.coordinates.map((poly) => {
      if (!Array.isArray(poly) || poly.length === 0) {
        throw new Error(`GeoMap2D MultiPolygon "${id}" contains an empty polygon`);
      }
      return poly.map(normalizeRingCoords);
    });
    return { ...baseMeta, geometryType: 'MultiPolygon', polygons };
  }
  if (geom.type === 'LineString') {
    const lines = [normalizeLineCoords(geom.coordinates)];
    return { ...baseMeta, geometryType: 'LineString', lines };
  }
  if (geom.type === 'MultiLineString') {
    if (!Array.isArray(geom.coordinates) || geom.coordinates.length === 0) {
      throw new Error(`GeoMap2D MultiLineString "${id}" has empty coordinates`);
    }
    const lines = geom.coordinates.map(normalizeLineCoords);
    return { ...baseMeta, geometryType: 'MultiLineString', lines };
  }
  if (geom.type === 'Point') {
    const points = [readLonLat(geom.coordinates)];
    return { ...baseMeta, geometryType: 'Point', points };
  }
  if (geom.type === 'MultiPoint') {
    if (!Array.isArray(geom.coordinates) || geom.coordinates.length === 0) {
      throw new Error(`GeoMap2D MultiPoint "${id}" has empty coordinates`);
    }
    const points = geom.coordinates.map(readLonLat);
    return { ...baseMeta, geometryType: 'MultiPoint', points };
  }
  if (geom.type === 'GeometryCollection') {
    if (!Array.isArray(geom.geometries) || geom.geometries.length === 0) {
      throw new Error(`GeoMap2D GeometryCollection "${id}" has empty geometries`);
    }
    const polygons = [];
    const lines = [];
    const points = [];
    for (const sub of geom.geometries) {
      if (!sub || typeof sub !== 'object') continue;
      const normSub = normalizeGeoFeature({ type: 'Feature', id, properties: props, geometry: sub }, fallbackIdx);
      if (!normSub) continue;
      if (normSub.polygons) polygons.push(...normSub.polygons);
      if (normSub.lines) lines.push(...normSub.lines);
      if (normSub.points) points.push(...normSub.points);
    }
    const out = { ...baseMeta, geometryType: 'GeometryCollection' };
    if (polygons.length > 0) out.polygons = polygons;
    if (lines.length > 0) out.lines = lines;
    if (points.length > 0) out.points = points;
    return out;
  }

  throw new Error(`GeoMap2D unsupported GeoJSON geometry type "${geom.type}"`);
}

function parseMapDataObject(data, topoObject = null) {
  if (!data || typeof data !== 'object') {
    throw new Error('GeoMap2D map data must be a non-null object');
  }

  // TopoJSON v1 Topology
  if (isTopoJson(data)) {
    const fc = decodeTopoJson(data, topoObject);
    return parseMapDataObject(fc);
  }

  // Simplified SVG path collection
  if (Array.isArray(data.svgPaths)) {
    const vb = data.viewBox ?? { x: 0, y: 0, width: 1000, height: 500 };
    const features = [];
    for (let i = 0; i < data.svgPaths.length; i++) {
      const item = data.svgPaths[i];
      const spec = typeof item === 'string' ? { d: item } : item;
      if (!spec || typeof spec.d !== 'string') {
        throw new Error(`GeoMap2D svgPaths[${i}] requires a path "d" string`);
      }
      const parsed = parseSvgPath(spec.d);
      if (parsed.segments.length === 0) continue;
      const id = normalizeNfc(String(spec.id ?? `svg_${i}`));
      features.push({
        kind: 'svg',
        id,
        code: id,
        name: normalizeNfc(String(spec.name ?? id)),
        region: '',
        viewBox: spec.viewBox ?? vb,
        segments: parsed.segments,
        subpathBreaks: parsed.subpathBreaks,
        closedSubpaths: parsed.closedSubpaths,
      });
    }
    if (features.length === 0) {
      throw new Error('GeoMap2D svgPaths produced zero segments');
    }
    return features;
  }

  // Simplified regional JSON
  if (Array.isArray(data.regions)) {
    const features = [];
    for (let i = 0; i < data.regions.length; i++) {
      const r = data.regions[i];
      if (!r || typeof r !== 'object') {
        throw new Error(`GeoMap2D regions[${i}] must be an object`);
      }
      const id = normalizeNfc(String(r.id ?? r.code ?? r.name ?? `region_${i}`));
      const name = normalizeNfc(String(r.name ?? id));
      const code = normalizeNfc(String(r.code ?? ''));
      let polygons;
      if (Array.isArray(r.polygons)) {
        polygons = r.polygons.map((p) => p.map(normalizeRingCoords));
      } else if (Array.isArray(r.rings)) {
        polygons = [r.rings.map(normalizeRingCoords)];
      } else if (Array.isArray(r.ring)) {
        polygons = [[normalizeRingCoords(r.ring)]];
      } else if (Array.isArray(r.points)) {
        polygons = [[normalizeRingCoords(r.points)]];
      } else {
        throw new Error(`GeoMap2D regions[${i}] ("${id}") missing polygons/rings/points`);
      }
      features.push({
        kind: 'geo',
        id,
        code,
        name,
        region: normalizeNfc(String(r.region ?? '')),
        layer: normalizeNfc(String(r.layer ?? '')),
        polygons,
      });
    }
    if (features.length === 0) {
      throw new Error('GeoMap2D regions array is empty');
    }
    return features;
  }

  // RFC 7946 GeoJSON
  if (data.type === 'FeatureCollection') {
    if (!Array.isArray(data.features)) {
      throw new Error('GeoMap2D FeatureCollection requires a features array');
    }
    return data.features.map((f, idx) => normalizeGeoFeature(f, idx)).filter(Boolean);
  }
  if (
    data.type === 'Feature'
    || data.type === 'Polygon'
    || data.type === 'MultiPolygon'
    || data.type === 'LineString'
    || data.type === 'MultiLineString'
    || data.type === 'Point'
    || data.type === 'MultiPoint'
    || data.type === 'GeometryCollection'
  ) {
    const norm = normalizeGeoFeature(data, 0);
    return norm ? [norm] : [];
  }

  throw new Error(`GeoMap2D unrecognized map data format (type="${String(data.type)}")`);
}

function parseRawMapText(rawText, srcHint = '', topoObject = null) {
  const trimmed = String(rawText ?? '').trim();
  if (!trimmed) {
    throw new Error(`GeoMap2D map asset is empty${srcHint ? ` (${srcHint})` : ''}`);
  }
  if (trimmed.startsWith('<') || srcHint.split('?')[0].toLowerCase().endsWith('.svg')) {
    return parseSvgMapText(trimmed);
  }
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    throw new Error(`GeoMap2D failed to parse JSON map${srcHint ? ` (${srcHint})` : ''}: ${err.message}`);
  }
  return parseMapDataObject(parsed, topoObject);
}

function resolveNodeMapPaths(src, baseUrl = null) {
  const candidates = [];
  const urlMod = process.getBuiltinModule?.('node:url');
  const pathMod = process.getBuiltinModule?.('node:path');

  if (src.startsWith('file://')) {
    if (urlMod?.fileURLToPath) {
      candidates.push(urlMod.fileURLToPath(src));
    } else {
      candidates.push(new URL(src));
    }
    return candidates;
  }

  if (src.startsWith('/assets/')) {
    if (urlMod?.fileURLToPath) {
      candidates.push(urlMod.fileURLToPath(new URL(`../..${src}`, import.meta.url)));
    }
    if (pathMod?.resolve) {
      candidates.push(pathMod.resolve(process.cwd(), src.slice(1)));
    }
    candidates.push(src);
    return candidates;
  }

  if (src.startsWith('assets/')) {
    if (pathMod?.resolve) {
      candidates.push(pathMod.resolve(process.cwd(), src));
    }
    if (urlMod?.fileURLToPath) {
      candidates.push(urlMod.fileURLToPath(new URL(`../../${src}`, import.meta.url)));
    }
    candidates.push(src);
    return candidates;
  }

  if (src.startsWith('./') || src.startsWith('../')) {
    if (baseUrl) {
      try {
        const u = new URL(src, baseUrl);
        candidates.push(urlMod?.fileURLToPath ? urlMod.fileURLToPath(u) : u);
      } catch {
        // ignore invalid baseUrl
      }
    }
    if (pathMod?.resolve) {
      candidates.push(pathMod.resolve(process.cwd(), src));
    }
    if (urlMod?.fileURLToPath) {
      candidates.push(urlMod.fileURLToPath(new URL(src, import.meta.url)));
    }
    if (/^(?:\.\.\/)+assets\//.test(src)) {
      const stripped = src.replace(/^(?:\.\.\/)+/, '');
      if (!/\.\.(?:[\\/]|$)/.test(stripped)) {
        if (urlMod?.fileURLToPath) {
          candidates.push(urlMod.fileURLToPath(new URL(`../../${stripped}`, import.meta.url)));
        }
        if (pathMod?.resolve) {
          candidates.push(pathMod.resolve(process.cwd(), stripped));
        }
      }
    }
  }

  candidates.push(src);
  return candidates;
}

function normalizeBrowserMapUrl(src) {
  if (
    src.startsWith('/')
    || src.startsWith('./')
    || src.startsWith('../')
    || src.startsWith('data:')
    || src.startsWith('blob:')
  ) {
    return src;
  }
  if (src.startsWith('assets/')) {
    return `/${src}`;
  }
  return src;
}

/**
 * Create a fast precomputed projection closure for bulk vertex loops inside a single viewport.
 */
function createFastProjector(projOpts) {
  const { width, height, projection, bounds, centerLon, centerLat, roll, globeScale } = projOpts;
  if (projection === 'equirectangular') {
    const lonSpan = bounds.maxLon - bounds.minLon;
    const latSpan = bounds.maxLat - bounds.minLat;
    const invLon = 1 / lonSpan;
    const invLat = 1 / latSpan;
    return (lon, lat) => ({
      x: normZero(((lon - bounds.minLon) * invLon - 0.5) * width),
      y: normZero((0.5 - (lat - bounds.minLat) * invLat) * height),
    });
  }
  if (projection === 'mercator') {
    const invLon = 1 / (bounds.maxLon - bounds.minLon);
    const psiMin = mercatorPsi(bounds.minLat);
    const psiMax = mercatorPsi(bounds.maxLat);
    const denom = psiMax - psiMin;
    const invDenom = Math.abs(denom) > 1e-12 ? 1 / denom : 0;
    return (lon, lat) => {
      const u = (lon - bounds.minLon) * invLon;
      const v = invDenom !== 0 ? (mercatorPsi(lat) - psiMin) * invDenom : 0.5;
      return {
        x: normZero((u - 0.5) * width),
        y: normZero((0.5 - v) * height),
      };
    };
  }
  if (projection === 'naturalEarth' || projection === 'equalEarth') {
    const fwd = projection === 'equalEarth' ? equalEarthForwardRaw : naturalEarthForwardRaw;
    const tf = computePseudoCylTransform(projection, bounds, width, height, centerLon);
    return (lon, lat) => {
      const raw = fwd(lon, lat, centerLon);
      return {
        x: normZero((raw.x - tf.midX) * tf.scale),
        y: normZero(-(raw.y - tf.midY) * tf.scale),
      };
    };
  }
  // Orthographic
  const radius = getOrthographicRadius({ width, height, globeScale });
  const oParams = { centerLon, centerLat, roll };
  return (lon, lat) => {
    const v = orthographicUnitVec(lon, lat, oParams);
    return {
      x: normZero(v.x * radius),
      y: normZero(-v.y * radius),
      visible: v.z >= -1e-9,
      cosC: normZero(v.z),
    };
  };
}

function isRealCanvas2DCtx(ctx) {
  return (
    typeof globalThis.Path2D === 'function'
    && typeof globalThis.CanvasRenderingContext2D === 'function'
    && ctx instanceof globalThis.CanvasRenderingContext2D
  );
}

function buildPath2DFromPolylines(polylines, close) {
  if (typeof globalThis.Path2D !== 'function') return null;
  const p2d = new globalThis.Path2D();
  for (let i = 0; i < polylines.length; i++) {
    const pts = polylines[i];
    if (!pts || pts.length < (close ? 3 : 2)) continue;
    p2d.moveTo(pts[0].x, pts[0].y);
    for (let j = 1; j < pts.length; j++) {
      p2d.lineTo(pts[j].x, pts[j].y);
    }
    if (close) p2d.closePath();
  }
  return p2d;
}

function tracePolylinesOnCtx(ctx, polylines, close) {
  ctx.beginPath();
  for (let i = 0; i < polylines.length; i++) {
    const pts = polylines[i];
    if (!pts || pts.length < (close ? 3 : 2)) continue;
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let j = 1; j < pts.length; j++) {
      ctx.lineTo(pts[j].x, pts[j].y);
    }
    if (close) ctx.closePath();
  }
}

/**
 * Greedy deterministic AABB label collision avoidance manager.
 */
function createLabelPlacer(minX, minY, maxX, maxY, pad = 3) {
  const boxes = [];
  const overlaps = (a, b) => !(a.x1 <= b.x0 || a.x0 >= b.x1 || a.y1 <= b.y0 || a.y0 >= b.y1);

  return {
    boxes,
    reserve(x0, y0, x1, y1, extraPad = pad) {
      if (!Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(x1) || !Number.isFinite(y1)) return;
      boxes.push({
        x0: Math.min(x0, x1) - extraPad,
        y0: Math.min(y0, y1) - extraPad,
        x1: Math.max(x0, x1) + extraPad,
        y1: Math.max(y0, y1) + extraPad,
      });
    },
    tryPlace(candidates) {
      for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i];
        let x0;
        let x1;
        if (c.align === 'center') {
          x0 = c.x - c.w * 0.5;
          x1 = c.x + c.w * 0.5;
        } else if (c.align === 'right') {
          x0 = c.x - c.w;
          x1 = c.x;
        } else {
          x0 = c.x;
          x1 = c.x + c.w;
        }
        let y0;
        let y1;
        if (c.baseline === 'top') {
          y0 = c.y;
          y1 = c.y + c.h;
        } else if (c.baseline === 'bottom') {
          y0 = c.y - c.h;
          y1 = c.y;
        } else {
          y0 = c.y - c.h * 0.5;
          y1 = c.y + c.h * 0.5;
        }

        if (x0 < minX || x1 > maxX || y0 < minY || y1 > maxY) continue;
        const candBox = { x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad };
        let hit = false;
        for (let b = 0; b < boxes.length; b++) {
          if (overlaps(candBox, boxes[b])) {
            hit = true;
            break;
          }
        }
        if (!hit) {
          boxes.push(candBox);
          return c;
        }
      }
      return null;
    },
  };
}

function measureLabelWidth(ctx, text, fontSize) {
  if (typeof ctx.measureText === 'function') {
    const w = Number(ctx.measureText(text)?.width);
    if (Number.isFinite(w) && w > 0) return w;
  }
  return text.length * fontSize * 0.58;
}

function formatLonTick(lon) {
  const r = Math.round(lon * 10) / 10;
  if (Math.abs(r) < 1e-6) return '0°';
  if (Math.abs(Math.abs(r) - 180) < 1e-6) return '180°';
  return `${Math.abs(r)}°${r > 0 ? 'E' : 'W'}`;
}

function formatLatTick(lat) {
  const r = Math.round(lat * 10) / 10;
  if (Math.abs(r) < 1e-6) return '0°';
  return `${Math.abs(r)}°${r > 0 ? 'N' : 'S'}`;
}

function fitBoundsAspect(rawBounds, width, height, projection = 'mercator', padRatio = 0.06) {
  let { minLon, maxLon, minLat, maxLat } = validateGeoBounds(rawBounds);
  const lonPad = (maxLon - minLon) * padRatio;
  const latPad = (maxLat - minLat) * padRatio;
  minLon -= lonPad;
  maxLon += lonPad;
  minLat -= latPad;
  maxLat += latPad;

  const targetAspect = width / Math.max(1, height);
  if (projection === 'mercator') {
    minLat = clamp(minLat, -MERC_MAX_LAT, MERC_MAX_LAT);
    maxLat = clamp(maxLat, -MERC_MAX_LAT, MERC_MAX_LAT);
    let psiMin = mercatorPsi(minLat);
    let psiMax = mercatorPsi(maxLat);
    const psiSpan = Math.max(1e-9, psiMax - psiMin);
    const lonSpan = Math.max(1e-9, maxLon - minLon);
    const curAspect = (lonSpan * DEG2RAD) / psiSpan;
    if (curAspect < targetAspect) {
      const newLonSpan = (psiSpan * targetAspect) / DEG2RAD;
      const midLon = (minLon + maxLon) * 0.5;
      minLon = midLon - newLonSpan * 0.5;
      maxLon = midLon + newLonSpan * 0.5;
    } else if (curAspect > targetAspect) {
      const newPsiSpan = (lonSpan * DEG2RAD) / targetAspect;
      const midPsi = (psiMin + psiMax) * 0.5;
      psiMin = midPsi - newPsiSpan * 0.5;
      psiMax = midPsi + newPsiSpan * 0.5;
      minLat = clamp((2 * Math.atan(Math.exp(psiMin)) - Math.PI * 0.5) * RAD2DEG, -MERC_MAX_LAT, MERC_MAX_LAT);
      maxLat = clamp((2 * Math.atan(Math.exp(psiMax)) - Math.PI * 0.5) * RAD2DEG, -MERC_MAX_LAT, MERC_MAX_LAT);
    }
  } else {
    const lonSpan = Math.max(1e-9, maxLon - minLon);
    const latSpan = Math.max(1e-9, maxLat - minLat);
    const curAspect = lonSpan / latSpan;
    if (curAspect < targetAspect) {
      const newLonSpan = latSpan * targetAspect;
      const midLon = (minLon + maxLon) * 0.5;
      minLon = midLon - newLonSpan * 0.5;
      maxLon = midLon + newLonSpan * 0.5;
    } else if (curAspect > targetAspect) {
      const newLatSpan = lonSpan / targetAspect;
      const midLat = (minLat + maxLat) * 0.5;
      minLat = midLat - newLatSpan * 0.5;
      maxLat = midLat + newLatSpan * 0.5;
    }
  }
  return { minLon: normZero(minLon), maxLon: normZero(maxLon), minLat: normZero(minLat), maxLat: normZero(maxLat) };
}

function normalizeInsetSpec(raw, idx = 0) {
  if (!raw || typeof raw !== 'object') {
    throw new TypeError(`GeoMap2D inset[${idx}] must be an object`);
  }
  const id = normalizeNfc(String(raw.id ?? `inset_${idx}`));
  const bounds = validateGeoBounds(raw.bounds);
  const projection = raw.projection !== undefined && raw.projection !== null ? raw.projection : 'mercator';
  if (typeof projection !== 'string' || !INSET_PROJECTIONS.includes(projection)) {
    throw new RangeError(
      `GeoMap2D inset "${id}" unsupported projection "${String(projection)}"; expected one of ${INSET_PROJECTIONS.join(', ')}`,
    );
  }
  validateProjectionOpts({ width: 100, height: 100, projection, bounds });

  const position = raw.position !== undefined && raw.position !== null ? raw.position : 'top-right';
  if (typeof position !== 'string' || !VALID_INSET_POSITIONS.includes(position)) {
    throw new RangeError(
      `GeoMap2D inset "${id}" invalid position "${String(position)}"; expected one of ${VALID_INSET_POSITIONS.join(', ')}`,
    );
  }

  let connector = raw.connector !== undefined ? raw.connector : true;
  if (connector && typeof connector === 'object') {
    if (connector.sourceBounds !== undefined && connector.sourceBounds !== null) {
      validateGeoBounds(connector.sourceBounds);
    }
    connector = {
      ...connector,
      ...(connector.sourceBounds ? { sourceBounds: validateGeoBounds(connector.sourceBounds) } : {}),
    };
  }

  const title = raw.title != null ? normalizeNfc(String(raw.title)) : '';
  const badge = raw.badge != null ? normalizeNfc(String(raw.badge)) : '';
  const rect = raw.rect && typeof raw.rect === 'object'
    ? {
        x: Number(raw.rect.x),
        y: Number(raw.rect.y),
        width: Number(raw.rect.width),
        height: Number(raw.rect.height),
      }
    : null;
  if (rect && (!Number.isFinite(rect.x) || !Number.isFinite(rect.y) || !Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0)) {
    throw new RangeError(`GeoMap2D inset "${id}" has invalid rect`);
  }

  const graticuleStepRaw = finiteOr(raw.graticuleStep, 1);

  return {
    id,
    archipelago: raw.archipelago ? normalizeNfc(String(raw.archipelago)).toLowerCase() : null,
    title,
    badge,
    bounds,
    projection,
    rect,
    position,
    width: Math.max(60, finiteOr(raw.width, 220)),
    height: Math.max(60, finiteOr(raw.height, 170)),
    margin: Math.max(0, finiteOr(raw.margin, 14)),
    offsetX: finiteOr(raw.offsetX, 0),
    offsetY: finiteOr(raw.offsetY, 0),
    layers: Array.isArray(raw.layers) ? raw.layers.map((l) => normalizeNfc(String(l)).toLowerCase()) : null,
    highlightRegions: Array.isArray(raw.highlightRegions)
      ? raw.highlightRegions.map((r) => normalizeNfc(String(r)))
      : null,
    highlightStroke: raw.highlightStroke ?? null,
    archipelagoStroke: raw.archipelagoStroke ?? null,
    showArchipelagoBounds: Boolean(raw.showArchipelagoBounds ?? false),
    showArchipelagoLabels: Boolean(raw.showArchipelagoLabels ?? false),
    showIslandLabels: raw.showIslandLabels !== false,
    islandLabelIds: Array.isArray(raw.islandLabelIds)
      ? raw.islandLabelIds.map((k) => normalizeNfc(String(k)).toLowerCase())
      : null,
    maxIslandLabels: Math.max(0, Math.floor(finiteOr(raw.maxIslandLabels, 8))),
    graticule: raw.graticule !== false,
    graticuleStep: graticuleStepRaw > 0 ? graticuleStepRaw : 1,
    connector,
    borderColor: raw.borderColor ?? null,
    borderWidth: Math.max(0, finiteOr(raw.borderWidth, 1.2)),
    bgColor: raw.bgColor !== undefined ? raw.bgColor : '#0A0B0F',
    titleColor: raw.titleColor ?? null,
    visible: raw.visible !== false,
  };
}

export class GeoMap2D extends Node {
  constructor(opts = {}) {
    super({ idPrefix: 'geomap', ...opts });

    const validated = validateProjectionOpts(opts);
    this.width = validated.width;
    this.height = validated.height;
    this.projection = validated.projection;
    this.bounds = validated.bounds;
    this.centerLon = validated.centerLon;
    this.centerLat = validated.centerLat;
    this.roll = validated.roll;
    this.globeScale = validated.globeScale;

    const graticuleStep = opts.graticuleStep ?? 30;
    if (!Number.isFinite(graticuleStep) || graticuleStep <= 0) {
      throw new RangeError(`GeoMap2D graticuleStep must be > 0, got ${graticuleStep}`);
    }
    this.graticule = Boolean(opts.graticule ?? false);
    this.graticuleStep = graticuleStep;
    this.graticuleColor = opts.graticuleColor ?? PALETTE.inkFaint;

    this.bgColor = opts.bgColor !== undefined ? opts.bgColor : PALETTE.bgElevated;
    this.oceanFill = opts.oceanFill !== undefined
      ? opts.oceanFill
      : (this.projection === 'orthographic' || this.projection === 'naturalEarth' || this.projection === 'equalEarth'
          ? '#0B0D12'
          : null);
    this.rimColor = opts.rimColor ?? null;
    this.rimWidth = Number.isFinite(Number(opts.rimWidth)) ? Math.max(0, Number(opts.rimWidth)) : 1.25;

    this.landFill = opts.landFill ?? PALETTE.bgSubtle;
    this.landStroke = opts.landStroke ?? PALETTE.inkDim;
    this.strokeWidth = Number.isFinite(Number(opts.strokeWidth)) ? Math.max(0, Number(opts.strokeWidth)) : 1.2;

    this.highlightRegions = Array.isArray(opts.highlightRegions)
      ? opts.highlightRegions.map((r) => normalizeNfc(String(r)))
      : [];
    this.highlightFill = opts.highlightFill ?? 'rgba(234, 179, 8, 0.16)';
    this.highlightStroke = opts.highlightStroke ?? PALETTE.accentAmber;

    // Choropleth per-feature style map: { [idOrCode]: { fill?, stroke?, strokeWidth?, opacity?, label? } }
    this.featureStyles = opts.featureStyles && typeof opts.featureStyles === 'object' && !Array.isArray(opts.featureStyles)
      ? { ...opts.featureStyles }
      : {};

    // Zoomed editorial inset panels (e.g., Hoàng Sa & Trường Sa)
    if (opts.insets !== undefined && opts.insets !== null && !Array.isArray(opts.insets)) {
      throw new TypeError('GeoMap2D opts.insets must be an array of inset specifications');
    }
    this.insets = Array.isArray(opts.insets)
      ? opts.insets.map((ins, idx) => normalizeInsetSpec(ins, idx))
      : [];

    // Cartographic chrome (opt-in)
    this.showScaleBar = opts.showScaleBar ?? false;
    this.showCompassRose = opts.showCompassRose ?? false;
    this.showGraticuleLabels = opts.showGraticuleLabels ?? false;
    this.enableLabelCollisionAvoidance = opts.enableLabelCollisionAvoidance !== false;

    this.routeColor = opts.routeColor ?? PALETTE.accentAmber;
    this.secondaryRouteColor = opts.secondaryRouteColor ?? PALETTE.accentSlate;
    this.riverStroke = opts.riverStroke ?? PALETTE.accentSlate;
    this.riverWidth = Number.isFinite(Number(opts.riverWidth)) ? Math.max(0.2, Number(opts.riverWidth)) : 1.6;
    this.cityRadius = Number.isFinite(Number(opts.cityRadius)) ? Math.max(0.5, Number(opts.cityRadius)) : 3.5;
    this.cityColor = opts.cityColor ?? PALETTE.inkPure;
    this.archipelagoDotRadius = Number.isFinite(Number(opts.archipelagoDotRadius))
      ? Math.max(0.8, Number(opts.archipelagoDotRadius))
      : 2.1;
    this.archipelagoStroke = opts.archipelagoStroke ?? null;
    this.showArchipelagoBounds = opts.showArchipelagoBounds !== false;
    this.showFeatureLabels = Boolean(opts.showFeatureLabels ?? false);
    this.showArchipelagoLabels = Boolean(opts.showArchipelagoLabels ?? opts.showFeatureLabels ?? false);
    this.topoObject = opts.topoObject ?? null;
    this.layers = Array.isArray(opts.layers)
      ? opts.layers.map((l) => normalizeNfc(String(l)).toLowerCase())
      : null;

    this.autoFitBounds = Boolean(opts.autoFitBounds ?? false);
    this.fitTarget = opts.fitTarget ?? null;
    this.fitOptions = opts.fitOptions && typeof opts.fitOptions === 'object' ? { ...opts.fitOptions } : {};
    this.fitBoundsPadding = clamp(
      Number.isFinite(Number(opts.fitBoundsPadding)) ? Number(opts.fitBoundsPadding) : 0.08,
      0,
      0.45,
    );
    const minSpanDeg = opts.fitBoundsMinSpanDeg ?? 0.05;
    if (typeof minSpanDeg !== 'number' || !Number.isFinite(minSpanDeg) || minSpanDeg <= 0) {
      throw new RangeError(`GeoMap2D fitBoundsMinSpanDeg must be > 0, got ${minSpanDeg}`);
    }
    this.fitBoundsMinSpanDeg = minSpanDeg;

    this.borderColor = opts.borderColor ?? PALETTE.inkFaint;
    this.borderWidth = Number.isFinite(Number(opts.borderWidth)) ? Math.max(0, Number(opts.borderWidth)) : 1;

    this.drawProgress = opts.drawProgress ?? 1;
    this.routeProgress = opts.routeProgress ?? 1;

    const fontSize = opts.fontSize ?? 15;
    if (!Number.isFinite(fontSize) || fontSize <= 0) {
      throw new RangeError(`GeoMap2D fontSize must be > 0, got ${fontSize}`);
    }
    this.fontSize = fontSize;
    this.fontFamily = resolveFontFamily(opts.fontFamily ?? 'sans');
    this.labelColor = opts.labelColor ?? PALETTE.ink;

    this.src = opts.src ? String(opts.src) : null;
    if (this.src && isRemoteUrl(this.src)) {
      throw new Error('GeoMap2D forbids remote network fetches; bundle map under assets/maps/');
    }

    this.routes = [];
    this.markers = [];

    // Non-snapshotted internal caches & async state (underscore-prefixed for Node.captureInitialState)
    this._baseUrl = opts.baseUrl ?? null;
    this._syncLoad = opts.syncLoad !== false;
    this._features = [];
    this._maxViewportCacheEntries = Math.max(
      1,
      Math.min(16, Math.floor(Number(opts.maxViewportCacheEntries ?? DEFAULT_MAX_VIEWPORT_CACHE) || DEFAULT_MAX_VIEWPORT_CACHE)),
    );
    this._viewportCache = new Map();
    this._legacyRouteVps = [];
    this._ready = false;
    this._loadError = null;
    this._readyPromise = Promise.resolve(this);
    this._renderGate = opts.renderGate ?? null;
    this._timelineRuler = opts.timelineRuler ?? null;
    this._eras = [];
    this._pairedMedia = null;

    if (opts.data != null) {
      this._features = parseMapDataObject(opts.data, this.topoObject);
      this._ready = true;
    } else if (this.src) {
      this._initSourceLoad();
    } else {
      this._ready = true;
    }

    if (Array.isArray(opts.routes)) {
      for (const r of opts.routes) {
        this.addRoute(r);
      }
    }
    if (Array.isArray(opts.markers)) {
      for (const m of opts.markers) {
        this.addMarker(m);
      }
    }
    if (this._timelineRuler && Array.isArray(opts.eras)) {
      this.pairWithTimelineRuler(this._timelineRuler, opts.eras, { timeline: opts.timeline });
    }
    if (this.autoFitBounds && this._ready) {
      this.fitBounds(this.fitTarget, this.fitOptions);
    }
    if (this._renderGate) {
      this.registerWithRenderGate(this._renderGate);
    }
  }

  _getProjectionOpts() {
    return {
      width: this.width,
      height: this.height,
      projection: this.projection,
      bounds: this.bounds,
      centerLon: this.centerLon,
      centerLat: this.centerLat,
      roll: this.roll,
      globeScale: this.globeScale,
    };
  }

  _getViewportCacheKey() {
    const b = this.bounds;
    return [
      this.projection,
      `${this.width}x${this.height}`,
      `${Number(b.minLon).toFixed(6)},${Number(b.maxLon).toFixed(6)},${Number(b.minLat).toFixed(6)},${Number(b.maxLat).toFixed(6)}`,
      `${Number(this.centerLon).toFixed(4)},${Number(this.centerLat).toFixed(4)},${Number(this.roll).toFixed(4)},${Number(this.globeScale).toFixed(4)}`,
    ].join('|');
  }

  _getViewportCache() {
    const key = this._getViewportCacheKey();
    const existing = this._viewportCache.get(key);
    if (existing) {
      // Refresh LRU recency
      this._viewportCache.delete(key);
      this._viewportCache.set(key, existing);
      return existing;
    }
    const projOpts = this._getProjectionOpts();
    const entry = {
      key,
      projOpts,
      fastProject: createFastProjector(projOpts),
      boundary: buildProjectionBoundary(projOpts),
      fastGeoms: new Map(),
      vectorPaths: new Map(),
      routes: new Map(),
      centroids: new Map(),
    };
    this._viewportCache.set(key, entry);
    while (this._viewportCache.size > this._maxViewportCacheEntries) {
      const oldestKey = this._viewportCache.keys().next().value;
      this._viewportCache.delete(oldestKey);
    }
    return entry;
  }

  clearCaches() {
    this._viewportCache.clear();
    return this;
  }

  getCacheStats() {
    let fastGeoms = 0;
    let vectorPaths = 0;
    let routes = 0;
    for (const entry of this._viewportCache.values()) {
      for (const bucket of entry.fastGeoms.values()) {
        fastGeoms += Object.keys(bucket).length;
      }
      for (const bucket of entry.vectorPaths.values()) {
        vectorPaths += Object.keys(bucket).length;
      }
      routes += entry.routes.size;
    }
    return {
      viewportCount: this._viewportCache.size,
      maxViewports: this._maxViewportCacheEntries,
      fastGeoms,
      vectorPaths,
      routes,
    };
  }

  _initSourceLoad() {
    if (!this.src) {
      this._ready = true;
      return;
    }

    if (this.src.startsWith('data:')) {
      try {
        const raw = decodeDataUrlText(this.src);
        this._features = parseRawMapText(raw, 'data:', this.topoObject);
        this._viewportCache.clear();
        this._ready = true;
        this._readyPromise = Promise.resolve(this);
      } catch (err) {
        this._loadError = err;
        this._ready = false;
        this._readyPromise = Promise.reject(err);
        this._readyPromise.catch(() => {});
      }
      return;
    }

    const isBrowser = typeof document !== 'undefined' || typeof window !== 'undefined';
    if (!isBrowser && typeof process !== 'undefined' && typeof process.getBuiltinModule === 'function') {
      const fs = process.getBuiltinModule('node:fs');
      const fsPromises = process.getBuiltinModule('node:fs/promises');
      const candidates = resolveNodeMapPaths(this.src, this._baseUrl);

      if (this._syncLoad && fs && typeof fs.readFileSync === 'function') {
        let loadedText = null;
        let lastErr = null;
        for (const p of candidates) {
          try {
            loadedText = fs.readFileSync(p, 'utf8');
            break;
          } catch (err) {
            lastErr = err;
          }
        }
        if (loadedText !== null) {
          try {
            this._features = parseRawMapText(loadedText, this.src, this.topoObject);
            this._viewportCache.clear();
            this._ready = true;
            this._readyPromise = Promise.resolve(this);
          } catch (parseErr) {
            this._loadError = parseErr;
            this._ready = false;
            this._readyPromise = Promise.reject(parseErr);
            this._readyPromise.catch(() => {});
          }
        } else {
          const missingErr = new Error(
            `GeoMap2D failed to load local map "${this.src}": ${lastErr?.message ?? 'file not found'}`,
          );
          this._loadError = missingErr;
          this._ready = false;
          this._readyPromise = Promise.reject(missingErr);
          this._readyPromise.catch(() => {});
        }
        return;
      }

      if (fsPromises && typeof fsPromises.readFile === 'function') {
        this._readyPromise = (async () => {
          let loadedText = null;
          let lastErr = null;
          for (const p of candidates) {
            try {
              loadedText = await fsPromises.readFile(p, 'utf8');
              break;
            } catch (err) {
              lastErr = err;
            }
          }
          if (loadedText === null) {
            const err = new Error(
              `GeoMap2D failed to load local map "${this.src}": ${lastErr?.message ?? 'file not found'}`,
            );
            this._loadError = err;
            throw err;
          }
          try {
            this._features = parseRawMapText(loadedText, this.src, this.topoObject);
            this._viewportCache.clear();
            this._ready = true;
            if (this.autoFitBounds) {
              this.fitBounds(this.fitTarget, this.fitOptions);
              if (this._initialState) {
                this._initialState.bounds = { ...this.bounds };
              }
            }
            return this;
          } catch (parseErr) {
            this._loadError = parseErr;
            throw parseErr;
          }
        })();
        this._readyPromise.catch(() => {});
        return;
      }
    }

    if (typeof fetch === 'function') {
      const resolvedUrl = normalizeBrowserMapUrl(this.src);
      this._readyPromise = fetch(resolvedUrl)
        .then(async (res) => {
          if (!res.ok) {
            throw new Error(`GeoMap2D failed to load local asset "${resolvedUrl}" (HTTP ${res.status})`);
          }
          const raw = await res.text();
          this._features = parseRawMapText(raw, resolvedUrl, this.topoObject);
          this._viewportCache.clear();
          this._ready = true;
          if (this.autoFitBounds) {
            this.fitBounds(this.fitTarget, this.fitOptions);
            if (this._initialState) {
              this._initialState.bounds = { ...this.bounds };
            }
          }
          return this;
        })
        .catch((err) => {
          this._loadError = err;
          this._ready = false;
          throw err;
        });
      this._readyPromise.catch(() => {});
      return;
    }

    const err = new Error(`GeoMap2D has no offline loader available for "${this.src}"`);
    this._loadError = err;
    this._readyPromise = Promise.reject(err);
    this._readyPromise.catch(() => {});
  }

  whenReady() {
    return this._readyPromise;
  }

  registerWithRenderGate(renderGate) {
    if (!renderGate || typeof renderGate.delayRender !== 'function') return this;
    this._renderGate = renderGate;
    if (!this.src && !this._loadError) return this;
    if (this._loadError) {
      renderGate.cancelRender(this._loadError);
      return this;
    }
    const handle = renderGate.delayRender(`geomap_${this.id}`);
    this._readyPromise.then(
      () => renderGate.continueRender(handle),
      (err) => renderGate.cancelRender(err),
    );
    return this;
  }

  project(lon, lat) {
    return projectGeoCoord(lon, lat, this._getProjectionOpts());
  }

  unproject(px, py) {
    return unprojectGeoCoord(px, py, this._getProjectionOpts());
  }

  /**
   * Pure non-mutating bounds computation for `fitBounds()` and `flyTo()`.
   */
  _computeFittedBounds(boundsOrFeatures = null, opts = {}) {
    const cfg = opts && typeof opts === 'object' ? opts : {};
    const minSpanDeg = cfg.minSpanDeg ?? this.fitBoundsMinSpanDeg;
    if (typeof minSpanDeg !== 'number' || !Number.isFinite(minSpanDeg) || minSpanDeg <= 0) {
      throw new RangeError(`GeoMap2D.fitBounds minSpanDeg must be > 0, got ${minSpanDeg}`);
    }

    const coords = [];
    const sovereigntyBoxCoords = [];
    const pushCoord = (lon, lat) => {
      if (Number.isFinite(lon) && Number.isFinite(lat)) {
        coords.push({ lon, lat });
      }
    };
    const pushSovereigntyBounds = (sb) => {
      if (!this.showArchipelagoBounds || !sb || typeof sb !== 'object') return;
      if (Number.isFinite(sb.minLon) && Number.isFinite(sb.minLat)) {
        sovereigntyBoxCoords.push({ lon: sb.minLon, lat: sb.minLat });
      }
      if (Number.isFinite(sb.maxLon) && Number.isFinite(sb.maxLat)) {
        sovereigntyBoxCoords.push({ lon: sb.maxLon, lat: sb.maxLat });
      }
    };

    const extractFromNormalizedFeature = (feat) => {
      if (!feat || typeof feat !== 'object') return;
      if (Array.isArray(feat.polygons)) {
        for (const poly of feat.polygons) {
          for (const ring of poly) {
            for (const pt of ring) pushCoord(pt.lon, pt.lat);
          }
        }
      }
      if (Array.isArray(feat.lines)) {
        for (const line of feat.lines) {
          for (const pt of line) pushCoord(pt.lon, pt.lat);
        }
      }
      if (Array.isArray(feat.points)) {
        for (const pt of feat.points) pushCoord(pt.lon, pt.lat);
      }
      if (feat.sovereigntyBounds) {
        pushSovereigntyBounds(feat.sovereigntyBounds);
      }
      if (Array.isArray(feat.archipelagos)) {
        for (const arch of feat.archipelagos) {
          for (const pt of arch.islands) pushCoord(pt.lon, pt.lat);
          if (arch.sovereigntyBounds) {
            pushSovereigntyBounds(arch.sovereigntyBounds);
          }
        }
      }
    };

    const extractFromItem = (item) => {
      if (Array.isArray(item) && item.length >= 2 && typeof item[0] === 'number' && typeof item[1] === 'number') {
        const pt = readLonLat(item);
        pushCoord(pt.lon, pt.lat);
        return;
      }
      if (!item || typeof item !== 'object') {
        throw new TypeError(`GeoMap2D.fitBounds unsupported target item: ${String(item)}`);
      }
      if ('minLon' in item && 'maxLon' in item && 'minLat' in item && 'maxLat' in item) {
        const bMinLon = Number(item.minLon);
        const bMaxLon = Number(item.maxLon);
        const bMinLat = Number(item.minLat);
        const bMaxLat = Number(item.maxLat);
        if (
          !Number.isFinite(bMinLon) || !Number.isFinite(bMaxLon)
          || !Number.isFinite(bMinLat) || !Number.isFinite(bMaxLat)
          || bMaxLon < bMinLon || bMaxLat < bMinLat
        ) {
          throw new RangeError(
            `GeoMap2D.fitBounds invalid bounds object: minLon=${item.minLon}, maxLon=${item.maxLon}, minLat=${item.minLat}, maxLat=${item.maxLat}`,
          );
        }
        pushCoord(bMinLon, bMinLat);
        pushCoord(bMaxLon, bMaxLat);
        return;
      }
      if (item.kind === 'geo') {
        extractFromNormalizedFeature(item);
        return;
      }
      if (isTopoJson(item)) {
        extractFromItem(decodeTopoJson(item, this.topoObject));
        return;
      }
      if (item.type === 'FeatureCollection' && Array.isArray(item.features)) {
        for (const f of item.features) extractFromItem(f);
        return;
      }
      if (
        item.type === 'Feature'
        || item.type === 'Polygon'
        || item.type === 'MultiPolygon'
        || item.type === 'LineString'
        || item.type === 'MultiLineString'
        || item.type === 'Point'
        || item.type === 'MultiPoint'
        || item.type === 'GeometryCollection'
      ) {
        extractFromNormalizedFeature(normalizeGeoFeature(item));
        return;
      }
      if ('lon' in item || 'lng' in item || 'x' in item || 'lat' in item || 'y' in item) {
        const pt = readLonLat(item);
        pushCoord(pt.lon, pt.lat);
        return;
      }
      throw new TypeError('GeoMap2D.fitBounds unrecognized target object');
    };

    const matchFeatureKeys = (keys) => {
      const keySet = new Set(keys.map((k) => normalizeNfc(String(k)).toLowerCase()));
      for (const feat of this._features) {
        const layer = (feat.layer || '').toLowerCase();
        const isSovereigntyChild = layer === 'island' || layer === 'archipelago';
        if (
          (feat.id && keySet.has(feat.id.toLowerCase()))
          || (feat.code && keySet.has(feat.code.toLowerCase()))
          || (feat.name && keySet.has(feat.name.toLowerCase()))
          || (feat.nameVi && keySet.has(feat.nameVi.toLowerCase()))
          || (feat.archipelago && keySet.has(feat.archipelago.toLowerCase()))
          || (isSovereigntyChild && feat.parentCode && keySet.has(feat.parentCode.toLowerCase()))
        ) {
          extractFromNormalizedFeature(feat);
        }
      }
    };

    if (boundsOrFeatures === null || boundsOrFeatures === undefined) {
      const activeLayers = Array.isArray(cfg.layers)
        ? cfg.layers.map((l) => normalizeNfc(String(l)).toLowerCase())
        : this.layers;
      const layerSet = Array.isArray(activeLayers) && activeLayers.length > 0 ? new Set(activeLayers) : null;
      for (const feat of this._features) {
        if (layerSet && !layerSet.has((feat.layer || '').toLowerCase())) continue;
        extractFromNormalizedFeature(feat);
      }
      if (cfg.includeOverlays !== false) {
        for (const r of this.routes) {
          for (const pt of r.points) pushCoord(pt.lon, pt.lat);
        }
        for (const m of this.markers) {
          pushCoord(m.lon, m.lat);
        }
      }
    } else if (typeof boundsOrFeatures === 'string') {
      matchFeatureKeys([boundsOrFeatures]);
    } else if (Array.isArray(boundsOrFeatures)) {
      if (boundsOrFeatures.length > 0 && boundsOrFeatures.every((x) => typeof x === 'string')) {
        matchFeatureKeys(boundsOrFeatures);
      } else {
        for (const item of boundsOrFeatures) extractFromItem(item);
      }
    } else {
      extractFromItem(boundsOrFeatures);
    }

    if (coords.length === 0 && sovereigntyBoxCoords.length > 0) {
      coords.push(...sovereigntyBoxCoords);
    }

    if (coords.length === 0) {
      if (cfg.fallbackToDefault === true) {
        return { ...DEFAULT_GEO_BOUNDS };
      }
      throw new RangeError('GeoMap2D.fitBounds requires at least one valid geographic coordinate');
    }

    let rawMinLon = Infinity;
    let rawMaxLon = -Infinity;
    let rawMinLat = Infinity;
    let rawMaxLat = -Infinity;
    for (const c of coords) {
      if (c.lon < rawMinLon) rawMinLon = c.lon;
      if (c.lon > rawMaxLon) rawMaxLon = c.lon;
      if (c.lat < rawMinLat) rawMinLat = c.lat;
      if (c.lat > rawMaxLat) rawMaxLat = c.lat;
    }

    let minLon = rawMinLon;
    let maxLon = rawMaxLon;
    let minLat = rawMinLat;
    let maxLat = rawMaxLat;

    if (maxLon - minLon < minSpanDeg) {
      const midLon = (minLon + maxLon) * 0.5;
      minLon = midLon - minSpanDeg * 0.5;
      maxLon = midLon + minSpanDeg * 0.5;
    }
    if (maxLat - minLat < minSpanDeg) {
      const midLat = (minLat + maxLat) * 0.5;
      minLat = midLat - minSpanDeg * 0.5;
      maxLat = midLat + minSpanDeg * 0.5;
    }

    const rawPad = cfg.padding ?? this.fitBoundsPadding;
    const padRatio = clamp(Number.isFinite(Number(rawPad)) ? Number(rawPad) : 0.08, 0, 0.45);
    const lonPad = (maxLon - minLon) * padRatio;
    const latPad = (maxLat - minLat) * padRatio;
    minLon -= lonPad;
    maxLon += lonPad;
    minLat -= latPad;
    maxLat += latPad;

    for (const c of sovereigntyBoxCoords) {
      if (c.lon < minLon) minLon = c.lon;
      if (c.lon > maxLon) maxLon = c.lon;
      if (c.lat < minLat) minLat = c.lat;
      if (c.lat > maxLat) maxLat = c.lat;
    }

    if (cfg.preserveAspect !== false) {
      const targetAspect = this.width / this.height;
      if (this.projection === 'mercator') {
        const spanLatTarget = Math.min(MERC_MAX_LAT * 2, Math.max(minSpanDeg, maxLat - minLat));
        minLat = clamp(minLat, -MERC_MAX_LAT, MERC_MAX_LAT);
        maxLat = clamp(maxLat, -MERC_MAX_LAT, MERC_MAX_LAT);
        if (maxLat - minLat < spanLatTarget - 1e-12) {
          if (maxLat >= MERC_MAX_LAT - 1e-12) {
            minLat = Math.max(-MERC_MAX_LAT, maxLat - spanLatTarget);
          } else if (minLat <= -MERC_MAX_LAT + 1e-12) {
            maxLat = Math.min(MERC_MAX_LAT, minLat + spanLatTarget);
          } else {
            const mid = clamp((minLat + maxLat) * 0.5, -MERC_MAX_LAT + spanLatTarget * 0.5, MERC_MAX_LAT - spanLatTarget * 0.5);
            minLat = mid - spanLatTarget * 0.5;
            maxLat = mid + spanLatTarget * 0.5;
          }
        }
        let psiMin = mercatorPsi(minLat);
        let psiMax = mercatorPsi(maxLat);
        const psiSpan = Math.max(1e-9, psiMax - psiMin);
        const lonSpan = Math.max(1e-9, maxLon - minLon);
        const curAspect = (lonSpan * DEG2RAD) / psiSpan;
        if (curAspect < targetAspect) {
          const newLonSpan = (psiSpan * targetAspect) / DEG2RAD;
          const midLon = (minLon + maxLon) * 0.5;
          minLon = midLon - newLonSpan * 0.5;
          maxLon = midLon + newLonSpan * 0.5;
        } else if (curAspect > targetAspect) {
          const newPsiSpan = (lonSpan * DEG2RAD) / targetAspect;
          const midPsi = (psiMin + psiMax) * 0.5;
          psiMin = midPsi - newPsiSpan * 0.5;
          psiMax = midPsi + newPsiSpan * 0.5;
          minLat = clamp((2 * Math.atan(Math.exp(psiMin)) - Math.PI * 0.5) * RAD2DEG, -MERC_MAX_LAT, MERC_MAX_LAT);
          maxLat = clamp((2 * Math.atan(Math.exp(psiMax)) - Math.PI * 0.5) * RAD2DEG, -MERC_MAX_LAT, MERC_MAX_LAT);
        }
      } else {
        const lonSpan = Math.max(1e-9, maxLon - minLon);
        const latSpan = Math.max(1e-9, maxLat - minLat);
        const curAspect = lonSpan / latSpan;
        if (curAspect < targetAspect) {
          const newLonSpan = latSpan * targetAspect;
          const midLon = (minLon + maxLon) * 0.5;
          minLon = midLon - newLonSpan * 0.5;
          maxLon = midLon + newLonSpan * 0.5;
        } else if (curAspect > targetAspect) {
          const newLatSpan = lonSpan / targetAspect;
          const midLat = (minLat + maxLat) * 0.5;
          minLat = midLat - newLatSpan * 0.5;
          maxLat = midLat + newLatSpan * 0.5;
        }
      }
    }

    if (cfg.clampWorld !== false) {
      const lonSpan = Math.min(360, Math.max(minSpanDeg, maxLon - minLon));
      if (minLon < -180) {
        minLon = -180;
        maxLon = Math.min(180, -180 + lonSpan);
      }
      if (maxLon > 180) {
        maxLon = 180;
        minLon = Math.max(-180, 180 - lonSpan);
      }
      if (maxLon - minLon < lonSpan - 1e-12) {
        if (maxLon >= 180 - 1e-12) minLon = Math.max(-180, maxLon - lonSpan);
        else maxLon = Math.min(180, minLon + lonSpan);
      }
      const maxAbsLat = this.projection === 'mercator' ? MERC_MAX_LAT : 89.9;
      const latSpan = Math.min(maxAbsLat * 2, Math.max(minSpanDeg, maxLat - minLat));
      if (minLat < -maxAbsLat) {
        minLat = -maxAbsLat;
        maxLat = Math.min(maxAbsLat, -maxAbsLat + latSpan);
      }
      if (maxLat > maxAbsLat) {
        maxLat = maxAbsLat;
        minLat = Math.max(-maxAbsLat, maxAbsLat - latSpan);
      }
      if (maxLat - minLat < latSpan - 1e-12) {
        if (maxLat >= maxAbsLat - 1e-12) minLat = Math.max(-maxAbsLat, maxLat - latSpan);
        else maxLat = Math.min(maxAbsLat, minLat + latSpan);
      }
    }

    return {
      minLon: normZero(minLon),
      maxLon: normZero(maxLon),
      minLat: normZero(minLat),
      maxLat: normZero(maxLat),
    };
  }

  fitBounds(boundsOrFeatures = null, opts = {}) {
    this.bounds = this._computeFittedBounds(boundsOrFeatures, opts);
    this._viewportCache.clear();
    for (let i = 0; i < this.routes.length; i++) {
      this._compileRoutePath(this.routes[i], i);
    }
    return this;
  }

  /**
   * Deterministic, seek-invariant animated camera flight between geographic bounds
   * (or orthographic globe orientation when `projection === 'orthographic'`).
   * Works seamlessly with `Timeline.bake()` / `captureInitialState()` / `resetToInitialState()`.
   */
  flyTo(timeline, target, opts = {}) {
    if (!timeline || typeof timeline.action !== 'function') {
      throw new TypeError('GeoMap2D.flyTo requires a valid Timeline instance');
    }
    const cfg = opts && typeof opts === 'object' ? opts : {};
    const easeName = cfg.ease ?? 'power3.inOut';
    resolveEasing(easeName);

    const rawDuration = cfg.duration !== undefined ? Number(cfg.duration) : 1.5;
    if (!Number.isFinite(rawDuration) || rawDuration <= 0) {
      throw new RangeError(`GeoMap2D.flyTo duration must be a finite number > 0, got ${cfg.duration}`);
    }
    const duration = rawDuration;

    const sfxOpt = cfg.sfx !== undefined ? cfg.sfx : 'whoosh';
    if (typeof sfxOpt === 'string' && !resolveFoleyPreset(sfxOpt)) {
      throw new RangeError(`GeoMap2D.flyTo unknown sfx preset "${sfxOpt}"`);
    }
    const endSfxRaw = cfg.endSfx === true ? 'tick' : cfg.endSfx;
    if (typeof endSfxRaw === 'string' && !resolveFoleyPreset(endSfxRaw)) {
      throw new RangeError(`GeoMap2D.flyTo unknown endSfx preset "${endSfxRaw}"`);
    }

    // On orthographic globe, flyTo smoothly rotates the globe to the target coordinates/region
    if (this.projection === 'orthographic') {
      if (cfg.roll !== undefined && !Number.isFinite(Number(cfg.roll))) {
        throw new RangeError(`GeoMap2D.flyTo roll must be finite, got ${cfg.roll}`);
      }
      const orthoCfg = {
        ...cfg,
        duration,
        shortestPath: cfg.shortestPath ?? true,
      };
      if (
        target && typeof target === 'object' && !Array.isArray(target)
        && ('centerLon' in target || 'centerLat' in target || 'roll' in target || 'deltaLon' in target || 'lon' in target)
      ) {
        return this.rotateGlobe(timeline, target, orthoCfg);
      }
      if (isFeatureKeyTarget(target) || target === null || target === undefined) {
        return this.rotateGlobe(timeline, target, orthoCfg);
      }
      const targetBounds = this._computeFittedBounds(target, { ...cfg, preserveAspect: false });
      return this.rotateGlobe(
        timeline,
        {
          centerLon: (targetBounds.minLon + targetBounds.maxLon) * 0.5,
          centerLat: (targetBounds.minLat + targetBounds.maxLat) * 0.5,
          ...(cfg.roll !== undefined ? { roll: Number(cfg.roll) } : {}),
        },
        orthoCfg,
      );
    }

    const explicitFrom = cfg.from !== undefined && cfg.from !== null ? validateGeoBounds(cfg.from) : null;
    let resolvedTargetBounds = null;
    let deferredResolveErr = null;
    let isDeferred = false;

    if (
      target && typeof target === 'object' && !Array.isArray(target)
      && 'minLon' in target && 'maxLon' in target && 'minLat' in target && 'maxLat' in target
      && cfg.fit !== true
    ) {
      resolvedTargetBounds = validateGeoBounds(target);
    } else if (!this._ready && (isFeatureKeyTarget(target) || target === null || target === undefined)) {
      isDeferred = true;
      const resolveNow = () => {
        if (resolvedTargetBounds) return resolvedTargetBounds;
        if (deferredResolveErr) throw deferredResolveErr;
        if (!this._ready) {
          if (this._loadError) throw this._loadError;
          return null;
        }
        try {
          resolvedTargetBounds = this._computeFittedBounds(target, cfg);
          return resolvedTargetBounds;
        } catch (err) {
          deferredResolveErr = err;
          throw err;
        }
      };
      this._readyPromise.then(
        () => {
          try {
            resolveNow();
          } catch {
            // Cached on deferredResolveErr; thrown loudly on evaluation
          }
        },
        () => {},
      );
    } else {
      resolvedTargetBounds = this._computeFittedBounds(target, cfg);
    }

    const getTargetBounds = () => {
      if (resolvedTargetBounds) return resolvedTargetBounds;
      if (deferredResolveErr) throw deferredResolveErr;
      if (!this._ready) {
        if (this._loadError) throw this._loadError;
        return null;
      }
      try {
        resolvedTargetBounds = this._computeFittedBounds(target, cfg);
        return resolvedTargetBounds;
      } catch (err) {
        deferredResolveErr = err;
        throw err;
      }
    };
    void isDeferred;

    const at = cfg.at !== undefined ? cfg.at : timeline.cursor;
    const linearBounds = Boolean(cfg.linearBounds ?? false);

    timeline.registerTarget(this);

    timeline.action(
      at,
      duration,
      (p) => {
        const targetBounds = getTargetBounds();
        if (!targetBounds) return;
        const start = explicitFrom ?? this.bounds;
        if (p <= 0) {
          this.bounds = {
            minLon: normZero(start.minLon),
            maxLon: normZero(start.maxLon),
            minLat: normZero(start.minLat),
            maxLat: normZero(start.maxLat),
          };
          return;
        }
        if (p >= 1) {
          this.bounds = {
            minLon: normZero(targetBounds.minLon),
            maxLon: normZero(targetBounds.maxLon),
            minLat: normZero(targetBounds.minLat),
            maxLat: normZero(targetBounds.maxLat),
          };
          return;
        }
        if (linearBounds) {
          this.bounds = {
            minLon: normZero(lerp(start.minLon, targetBounds.minLon, p)),
            maxLon: normZero(lerp(start.maxLon, targetBounds.maxLon, p)),
            minLat: normZero(lerp(start.minLat, targetBounds.minLat, p)),
            maxLat: normZero(lerp(start.maxLat, targetBounds.maxLat, p)),
          };
          return;
        }
        const sSpanLon = Math.max(1e-6, start.maxLon - start.minLon);
        const sSpanLat = Math.max(1e-6, start.maxLat - start.minLat);
        const tSpanLon = Math.max(1e-6, targetBounds.maxLon - targetBounds.minLon);
        const tSpanLat = Math.max(1e-6, targetBounds.maxLat - targetBounds.minLat);
        const sMidLon = (start.minLon + start.maxLon) * 0.5;
        const sMidLat = (start.minLat + start.maxLat) * 0.5;
        const tMidLon = (targetBounds.minLon + targetBounds.maxLon) * 0.5;
        const tMidLat = (targetBounds.minLat + targetBounds.maxLat) * 0.5;

        const cLon = lerp(sMidLon, tMidLon, p);
        const cLat = lerp(sMidLat, tMidLat, p);
        const curSpanLon = sSpanLon * Math.pow(tSpanLon / sSpanLon, p);
        const curSpanLat = sSpanLat * Math.pow(tSpanLat / sSpanLat, p);
        this.bounds = {
          minLon: normZero(cLon - curSpanLon * 0.5),
          maxLon: normZero(cLon + curSpanLon * 0.5),
          minLat: normZero(cLat - curSpanLat * 0.5),
          maxLat: normZero(cLat + curSpanLat * 0.5),
        };
      },
      {
        target: this,
        at,
        duration,
        ease: easeName,
        persist: cfg.persist ?? true,
        sfx: sfxOpt || undefined,
        advance: cfg.advance !== undefined ? cfg.advance : (cfg.at === undefined),
        label: cfg.label ?? `geomap_flyto_${this.id}`,
      },
    );

    if (endSfxRaw) {
      timeline.sfx(endSfxRaw, at + duration);
    }
    return timeline;
  }

  /**
   * Deterministic, seek-invariant 3D globe rotation (`centerLon`, `centerLat`, `roll`) bound to Timeline.
   */
  rotateGlobe(timeline, target = {}, opts = {}) {
    if (!timeline || typeof timeline.action !== 'function') {
      throw new TypeError('GeoMap2D.rotateGlobe requires a valid Timeline instance');
    }
    const cfg = opts && typeof opts === 'object' ? opts : {};
    const easeName = cfg.ease ?? 'power3.inOut';
    resolveEasing(easeName);

    const rawDuration = cfg.duration !== undefined ? Number(cfg.duration) : 2.0;
    if (!Number.isFinite(rawDuration) || rawDuration <= 0) {
      throw new RangeError(`GeoMap2D.rotateGlobe duration must be a finite number > 0, got ${cfg.duration}`);
    }
    const duration = rawDuration;

    const sfxOpt = cfg.sfx !== undefined ? cfg.sfx : 'whoosh';
    if (typeof sfxOpt === 'string' && !resolveFoleyPreset(sfxOpt)) {
      throw new RangeError(`GeoMap2D.rotateGlobe unknown sfx preset "${sfxOpt}"`);
    }
    const endSfxRaw = cfg.endSfx === true ? 'tick' : cfg.endSfx;
    if (typeof endSfxRaw === 'string' && !resolveFoleyPreset(endSfxRaw)) {
      throw new RangeError(`GeoMap2D.rotateGlobe unknown endSfx preset "${endSfxRaw}"`);
    }

    if (cfg.roll !== undefined && !Number.isFinite(Number(cfg.roll))) {
      throw new RangeError(`GeoMap2D.rotateGlobe roll must be finite, got ${cfg.roll}`);
    }

    let explicitFrom = null;
    if (cfg.from !== undefined && cfg.from !== null) {
      if (typeof cfg.from !== 'object' || Array.isArray(cfg.from)) {
        throw new TypeError('GeoMap2D.rotateGlobe opts.from must be an object');
      }
      explicitFrom = { ...cfg.from };
      if (explicitFrom.centerLon === undefined && explicitFrom.lon !== undefined) {
        explicitFrom.centerLon = explicitFrom.lon;
      }
      if (explicitFrom.centerLat === undefined && explicitFrom.lat !== undefined) {
        explicitFrom.centerLat = explicitFrom.lat;
      }
      for (const k of ['centerLon', 'centerLat', 'roll']) {
        if (explicitFrom[k] !== undefined && !Number.isFinite(Number(explicitFrom[k]))) {
          throw new RangeError(`GeoMap2D.rotateGlobe from.${k} must be finite, got ${explicitFrom[k]}`);
        }
      }
      if (explicitFrom.centerLat !== undefined) {
        const latVal = Number(explicitFrom.centerLat);
        if (latVal < -90 || latVal > 90) {
          throw new RangeError(`GeoMap2D.rotateGlobe from.centerLat must be in [-90, 90], got ${explicitFrom.centerLat}`);
        }
      }
    }

    let resolvedSpec = null;
    let deferredResolveErr = null;

    const buildFeatureSpec = () => {
      const b = this._computeFittedBounds(target, { ...cfg, preserveAspect: false });
      return {
        centerLon: (b.minLon + b.maxLon) * 0.5,
        centerLat: (b.minLat + b.maxLat) * 0.5,
        ...(cfg.roll !== undefined ? { roll: Number(cfg.roll) } : {}),
      };
    };

    if (isFeatureKeyTarget(target) || target === null || target === undefined) {
      if (this._ready) {
        resolvedSpec = buildFeatureSpec();
      } else {
        this._readyPromise.then(
          () => {
            if (resolvedSpec || deferredResolveErr || !this._ready) return;
            try {
              resolvedSpec = buildFeatureSpec();
            } catch (err) {
              deferredResolveErr = err;
            }
          },
          () => {},
        );
      }
    } else if (Array.isArray(target) && target.length >= 2) {
      const pt = readLonLat(target);
      resolvedSpec = {
        centerLon: pt.lon,
        centerLat: pt.lat,
        ...(cfg.roll !== undefined ? { roll: Number(cfg.roll) } : {}),
      };
    } else if (target && typeof target === 'object') {
      const spec = { ...target };
      if (spec.centerLon === undefined && spec.lon !== undefined) spec.centerLon = Number(spec.lon);
      if (spec.centerLat === undefined && spec.lat !== undefined) spec.centerLat = Number(spec.lat);
      for (const k of ['centerLon', 'centerLat', 'roll', 'deltaLon', 'deltaLat', 'deltaRoll']) {
        if (spec[k] !== undefined && !Number.isFinite(Number(spec[k]))) {
          throw new RangeError(`GeoMap2D.rotateGlobe ${k} must be finite, got ${spec[k]}`);
        }
      }
      resolvedSpec = spec;
    } else {
      throw new TypeError('GeoMap2D.rotateGlobe requires a target object, [lon, lat], or feature key');
    }

    const getSpec = () => {
      if (resolvedSpec) return resolvedSpec;
      if (deferredResolveErr) throw deferredResolveErr;
      if (!this._ready) {
        if (this._loadError) throw this._loadError;
        return null;
      }
      try {
        resolvedSpec = buildFeatureSpec();
        return resolvedSpec;
      } catch (err) {
        deferredResolveErr = err;
        throw err;
      }
    };

    const shortestPath = Boolean(cfg.shortestPath ?? false);
    const at = cfg.at !== undefined ? cfg.at : timeline.cursor;

    timeline.registerTarget(this);

    timeline.action(
      at,
      duration,
      (p) => {
        const spec = getSpec();
        if (!spec) return;
        const sLon = explicitFrom?.centerLon !== undefined ? Number(explicitFrom.centerLon) : this.centerLon;
        const sLat = explicitFrom?.centerLat !== undefined ? Number(explicitFrom.centerLat) : this.centerLat;
        const sRoll = explicitFrom?.roll !== undefined ? Number(explicitFrom.roll) : this.roll;

        let tLon = sLon;
        if (spec.deltaLon !== undefined) {
          tLon = sLon + Number(spec.deltaLon);
        } else if (spec.centerLon !== undefined) {
          tLon = Number(spec.centerLon);
          if (shortestPath) {
            let diff = ((tLon - sLon + 180) % 360 + 360) % 360 - 180;
            tLon = sLon + diff;
          }
        }
        const tLat = spec.deltaLat !== undefined
          ? clamp(sLat + Number(spec.deltaLat), -90, 90)
          : (spec.centerLat !== undefined ? clamp(Number(spec.centerLat), -90, 90) : sLat);
        const tRoll = spec.deltaRoll !== undefined
          ? sRoll + Number(spec.deltaRoll)
          : (spec.roll !== undefined ? Number(spec.roll) : sRoll);

        const nextLon = (p >= 1 && spec.deltaLon === undefined && spec.centerLon !== undefined)
          ? wrapLonDeg(tLon)
          : lerp(sLon, tLon, p);
        this.centerLon = normZero(nextLon);
        this.centerLat = normZero(clamp(lerp(sLat, tLat, p), -90, 90));
        this.roll = normZero(lerp(sRoll, tRoll, p));
      },
      {
        target: this,
        at,
        duration,
        ease: easeName,
        persist: cfg.persist ?? true,
        sfx: sfxOpt || undefined,
        advance: cfg.advance !== undefined ? cfg.advance : (cfg.at === undefined),
        label: cfg.label ?? `geomap_globe_${this.id}`,
      },
    );

    if (endSfxRaw) {
      timeline.sfx(endSfxRaw, at + duration);
    }
    return timeline;
  }

  addRoute(routeOpts = {}) {
    if (!routeOpts || typeof routeOpts !== 'object') {
      throw new TypeError('GeoMap2D.addRoute requires a route options object');
    }
    const rawPoints = Array.isArray(routeOpts.points) ? routeOpts.points : [];
    if (rawPoints.length < 2) {
      throw new RangeError('GeoMap2D.addRoute requires at least 2 points');
    }
    const points = rawPoints.map(readLonLat);
    const id = routeOpts.id != null ? normalizeNfc(String(routeOpts.id)) : `route_${this.routes.length}`;
    const variant = routeOpts.variant ?? (routeOpts.secondary ? 'secondary' : 'primary');
    const defaultColor = variant === 'secondary' ? this.secondaryRouteColor : this.routeColor;
    const spec = {
      id,
      points,
      geodesic: routeOpts.geodesic !== false,
      segments: Math.max(1, Math.floor(routeOpts.segments ?? 24)),
      color: routeOpts.color ?? defaultColor,
      strokeWidth: Number.isFinite(Number(routeOpts.strokeWidth)) ? Math.max(0.2, Number(routeOpts.strokeWidth)) : 2.5,
      lineDash: Array.isArray(routeOpts.lineDash) ? [...routeOpts.lineDash] : [],
      drawProgress: routeOpts.drawProgress ?? null,
      showHead: routeOpts.showHead !== false,
      byArcLength: Boolean(routeOpts.byArcLength ?? true),
      label: routeOpts.label != null ? normalizeNfc(String(routeOpts.label)) : '',
    };
    const idx = this.routes.length;
    this.routes.push(spec);
    const routeVp = this._compileRoutePath(spec, idx);
    this._legacyRouteVps[idx] = routeVp;
    Object.defineProperty(spec, '_legacyVp', {
      value: routeVp,
      writable: true,
      configurable: true,
      enumerable: false,
    });
    return routeVp;
  }

  addMarker(markerOpts = {}) {
    if (!markerOpts || typeof markerOpts !== 'object') {
      throw new TypeError('GeoMap2D.addMarker requires a marker options object');
    }
    const { lon, lat } = readLonLat(markerOpts);
    const id = markerOpts.id != null ? normalizeNfc(String(markerOpts.id)) : `marker_${this.markers.length}`;
    this.markers.push({
      id,
      lon,
      lat,
      label: markerOpts.label != null ? normalizeNfc(String(markerOpts.label)) : '',
      color: markerOpts.color ?? PALETTE.inkPure,
      ringColor: markerOpts.ringColor ?? PALETTE.accentAmber,
      highlight: Boolean(markerOpts.highlight ?? false),
      radius: Number.isFinite(Number(markerOpts.radius)) ? Math.max(1, Number(markerOpts.radius)) : 4,
      labelOffsetX: Number.isFinite(Number(markerOpts.labelOffsetX)) ? Number(markerOpts.labelOffsetX) : 8,
      labelOffsetY: Number.isFinite(Number(markerOpts.labelOffsetY)) ? Number(markerOpts.labelOffsetY) : -8,
    });
    return this;
  }

  animateRoute(timeline, routeIdOrIndex = 'all', opts = {}) {
    if (!timeline || typeof timeline.to !== 'function' || typeof timeline.action !== 'function') {
      throw new TypeError('GeoMap2D.animateRoute requires a valid Timeline instance');
    }
    const easeName = opts.ease ?? 'power3.inOut';
    resolveEasing(easeName);

    const sfxOpt = opts.sfx !== undefined ? opts.sfx : 'whoosh';
    if (typeof sfxOpt === 'string' && !resolveFoleyPreset(sfxOpt)) {
      throw new RangeError(`GeoMap2D.animateRoute unknown sfx preset "${sfxOpt}"`);
    }
    const endSfxRaw = opts.endSfx === true ? 'chime' : opts.endSfx;
    if (typeof endSfxRaw === 'string' && !resolveFoleyPreset(endSfxRaw)) {
      throw new RangeError(`GeoMap2D.animateRoute unknown endSfx preset "${endSfxRaw}"`);
    }

    const at = opts.at !== undefined ? opts.at : timeline.cursor;
    const duration = Math.max(0.0001, opts.duration ?? 1.2);
    const fromVal = clamp(Number(opts.from ?? 0), 0, 1);
    const toVal = clamp(Number(opts.to ?? 1), 0, 1);

    timeline.registerTarget(this);

    if (routeIdOrIndex == null || routeIdOrIndex === 'all') {
      timeline.to(
        this,
        { routeProgress: toVal },
        {
          from: { routeProgress: fromVal },
          at,
          duration,
          ease: easeName,
          sfx: sfxOpt || undefined,
          advance: opts.advance !== undefined ? opts.advance : (opts.at === undefined),
          label: opts.label ?? `geomap_routes_${this.id}`,
        },
      );
    } else {
      let idx = -1;
      if (typeof routeIdOrIndex === 'number' && Number.isInteger(routeIdOrIndex)) {
        idx = routeIdOrIndex;
      } else {
        const key = normalizeNfc(String(routeIdOrIndex));
        idx = this.routes.findIndex((r) => r.id === key || r.label === key);
      }
      if (idx < 0 || idx >= this.routes.length) {
        throw new RangeError(`GeoMap2D.animateRoute unknown route "${String(routeIdOrIndex)}"`);
      }
      if (this.routes[idx].drawProgress === null || this.routes[idx].drawProgress === undefined) {
        this.routes[idx].drawProgress = fromVal;
      }
      timeline.action(
        at,
        duration,
        (p) => {
          if (this.routes[idx]) {
            this.routes[idx].drawProgress = lerp(fromVal, toVal, p);
          }
        },
        {
          target: this,
          at,
          duration,
          ease: easeName,
          persist: opts.persist ?? true,
          sfx: sfxOpt || undefined,
          advance: opts.advance !== undefined ? opts.advance : (opts.at === undefined),
          label: opts.label ?? `geomap_route_${this.routes[idx].id}`,
        },
      );
    }

    if (endSfxRaw) {
      timeline.sfx(endSfxRaw, at + duration);
    }
    return timeline;
  }

  attachSfxCues(timeline, cuesOrOpts = {}) {
    if (!timeline || typeof timeline.sfx !== 'function' || typeof timeline.toAudioEventGraph !== 'function') {
      throw new TypeError('GeoMap2D.attachSfxCues requires a valid Timeline instance');
    }

    const cueList = [];
    if (Array.isArray(cuesOrOpts)) {
      for (const c of cuesOrOpts) {
        if (!c || typeof c !== 'object') continue;
        const preset = c.preset ?? c.id ?? 'tick';
        if (!resolveFoleyPreset(preset)) {
          throw new RangeError(`GeoMap2D.attachSfxCues unknown foley preset "${preset}"`);
        }
        cueList.push({
          preset,
          time: Math.max(0, Number(c.time ?? 0) || 0),
          volume: c.volume ?? 0.65,
          pitch: c.pitch ?? 1.0,
          pan: c.pan ?? 0,
          label: normalizeNfc(String(c.label ?? `geomap_${preset}`)),
        });
      }
    } else {
      const cfg = cuesOrOpts && typeof cuesOrOpts === 'object' ? cuesOrOpts : {};
      const startTime = Math.max(0, Number(cfg.startTime ?? 0) || 0);
      const step = Math.max(0.05, Number(cfg.step ?? 0.45) || 0.45);
      const routePreset = cfg.routePreset ?? 'whoosh';
      const markerPreset = cfg.markerPreset ?? 'tick';
      const arrivePreset = cfg.arrivePreset ?? 'chime';
      for (const p of [routePreset, markerPreset, arrivePreset]) {
        if (p && !resolveFoleyPreset(p)) {
          throw new RangeError(`GeoMap2D.attachSfxCues unknown foley preset "${p}"`);
        }
      }
      if (routePreset && this.routes.length > 0) {
        for (let i = 0; i < this.routes.length; i++) {
          cueList.push({
            preset: routePreset,
            time: startTime + i * step,
            volume: 0.6,
            pitch: 1 + i * 0.04,
            label: `geomap_route_${this.routes[i].id}`,
          });
        }
      }
      if (markerPreset && this.markers.length > 0) {
        const markerBase = startTime + Math.max(0, this.routes.length) * step;
        for (let i = 0; i < this.markers.length; i++) {
          const px = this.project(this.markers[i].lon, this.markers[i].lat).x;
          const pan = clamp(px / Math.max(1, this.width * 0.5), -0.7, 0.7);
          cueList.push({
            preset: markerPreset,
            time: markerBase + i * 0.18,
            volume: 0.48,
            pan,
            label: `geomap_marker_${this.markers[i].id}`,
          });
        }
      }
      if (arrivePreset) {
        cueList.push({
          preset: arrivePreset,
          time: startTime + Math.max(1, this.routes.length) * step,
          volume: 0.65,
          label: `geomap_arrive_${this.id}`,
        });
      }
    }

    for (const cue of cueList) {
      timeline.sfx(cue, cue.time);
    }
    return timeline.toAudioEventGraph();
  }

  pairWithTimelineRuler(timelineRuler, eras = [], opts = {}) {
    if (!timelineRuler || typeof timelineRuler !== 'object') {
      throw new TypeError('GeoMap2D.pairWithTimelineRuler requires a TimelineRuler instance');
    }
    this._timelineRuler = timelineRuler;
    const normalizedEras = (Array.isArray(eras) ? eras : [])
      .filter((e) => e && typeof e === 'object')
      .map((e, idx) => ({
        title: normalizeNfc(String(e.title ?? e.label ?? e.name ?? `ERA ${idx + 1}`)),
        time: Math.max(0, Number(e.time ?? e.startSec ?? e.at ?? 0) || 0),
        highlightRegions: Array.isArray(e.highlightRegions)
          ? e.highlightRegions.map((r) => normalizeNfc(String(r)))
          : null,
        routeProgress: e.routeProgress !== undefined ? clamp(Number(e.routeProgress), 0, 1) : null,
      }))
      .sort((a, b) => a.time - b.time);

    this._eras = normalizedEras;
    timelineRuler.chapters = normalizedEras.map((e) => ({
      title: e.title.toLocaleUpperCase('vi-VN').normalize('NFC'),
      time: e.time,
    }));

    const timeline = opts.timeline ?? null;
    if (timeline && typeof timeline.action === 'function' && normalizedEras.length > 0) {
      timeline.registerTarget(this);
      const totalDur = Math.max(timelineRuler.duration ?? 10, normalizedEras[normalizedEras.length - 1].time + 1);
      timeline.action(
        0,
        totalDur,
        (_p, globalTime) => {
          let active = normalizedEras[0];
          for (const era of normalizedEras) {
            if (globalTime + 1e-6 >= era.time) active = era;
            else break;
          }
          if (active.highlightRegions) {
            this.highlightRegions = [...active.highlightRegions];
          }
          if (active.routeProgress !== null) {
            this.routeProgress = active.routeProgress;
          }
        },
        { target: this, at: 0, duration: totalDur, advance: false, persist: true },
      );
      if (opts.sfx !== false) {
        for (const era of normalizedEras) {
          timeline.sfx({ preset: 'tick', volume: 0.45, label: `era_${era.title}` }, era.time);
        }
      }
    }
    return { timelineRuler, eras: normalizedEras };
  }

  pairWithArchivalPlate(archivalMedia, opts = {}) {
    if (!archivalMedia || typeof archivalMedia !== 'object' || typeof archivalMedia.getLocalBounds !== 'function') {
      throw new TypeError('GeoMap2D.pairWithArchivalPlate requires an ArchivalMedia instance');
    }
    this._pairedMedia = archivalMedia;
    const side = opts.side ?? 'right';
    const gap = Number.isFinite(Number(opts.gap)) ? Math.max(0, Number(opts.gap)) : 32;
    const mb = this.getLocalBounds();
    const pb = archivalMedia.getLocalBounds();

    const mapHalfW = mb.width * 0.5;
    const plateHalfW = pb.width * 0.5;
    const mapHalfH = mb.height * 0.5;
    const plateHalfH = pb.height * 0.5;

    let targetX = this.x;
    let targetY = this.y;
    if (side === 'left') {
      targetX = this.x - mapHalfW - gap - plateHalfW;
    } else if (side === 'right') {
      targetX = this.x + mapHalfW + gap + plateHalfW;
    } else if (side === 'top') {
      targetY = this.y - mapHalfH - gap - plateHalfH;
    } else if (side === 'bottom') {
      targetY = this.y + mapHalfH + gap + plateHalfH;
    }

    if (opts.clampToSafe !== false) {
      const maxX = LAYOUT.width * 0.5 - LAYOUT.safeX - plateHalfW;
      const minX = -LAYOUT.width * 0.5 + LAYOUT.safeX + plateHalfW;
      const minY = -LAYOUT.height * 0.5 + LAYOUT.safeY + plateHalfH;
      const maxY = LAYOUT.height * 0.5 - LAYOUT.rulerHeight - 24 - plateHalfH;
      if (minX <= maxX) targetX = clamp(targetX, minX, maxX);
      if (minY <= maxY) targetY = clamp(targetY, minY, maxY);
    }

    if (opts.applyPosition !== false) {
      archivalMedia.x = normZero(targetX);
      archivalMedia.y = normZero(targetY);
    }

    return {
      map: this,
      media: archivalMedia,
      anchor: { x: normZero(targetX), y: normZero(targetY) },
    };
  }

  /**
   * Compile a geo feature into fast projected polylines + native Path2D (for drawProgress >= 1).
   * Stored inside the bounded LRU viewport cache.
   */
  _compileFastGeoFeature(feat, mode, vpCache) {
    let featBucket = vpCache.fastGeoms.get(feat);
    if (featBucket && featBucket[mode]) return featBucket[mode];
    if (!featBucket) {
      featBucket = {};
      vpCache.fastGeoms.set(feat, featBucket);
    }

    const { projOpts, fastProject } = vpCache;
    const isOrtho = projOpts.projection === 'orthographic';
    const seamCenterLon = (projOpts.projection === 'naturalEarth' || projOpts.projection === 'equalEarth')
      ? projOpts.centerLon
      : 0;
    const polylines = [];
    const polygonGroups = [];

    if (mode === 'polygon' && feat.polygons) {
      for (let p = 0; p < feat.polygons.length; p++) {
        const polygon = feat.polygons[p];
        const projectedRings = [];
        for (let r = 0; r < polygon.length; r++) {
          const ring = polygon[r];
          if (isOrtho) {
            const clipped = clipOrthographicRing(ring, projOpts);
            for (let c = 0; c < clipped.length; c++) {
              if (clipped[c].length >= 3) {
                polylines.push(clipped[c]);
                projectedRings.push(clipped[c]);
              }
            }
          } else {
            const subRings = splitAntimeridianRing(ring, seamCenterLon);
            for (let s = 0; s < subRings.length; s++) {
              const sub = subRings[s];
              if (sub.length < 3) continue;
              const projected = new Array(sub.length);
              for (let k = 0; k < sub.length; k++) {
                projected[k] = fastProject(sub[k].lon, sub[k].lat);
              }
              polylines.push(projected);
              projectedRings.push(projected);
            }
          }
        }
        if (projectedRings.length > 0) {
          polygonGroups.push(projectedRings);
        }
      }
      const geom = {
        mode: 'polygon',
        polylines,
        polygonGroups,
        path2d: polylines.length > 0 ? buildPath2DFromPolylines(polylines, true) : null,
      };
      featBucket[mode] = geom;
      return geom;
    }

    if (mode === 'line' && feat.lines) {
      for (let l = 0; l < feat.lines.length; l++) {
        const line = feat.lines[l];
        if (isOrtho) {
          const clipped = clipOrthographicPolyline(line, projOpts);
          for (let c = 0; c < clipped.length; c++) {
            if (clipped[c].length >= 2) polylines.push(clipped[c]);
          }
        } else {
          const splitSubpaths = splitAntimeridianPoints(line, seamCenterLon);
          for (let s = 0; s < splitSubpaths.length; s++) {
            const sub = splitSubpaths[s];
            if (sub.length < 2) continue;
            const projected = new Array(sub.length);
            for (let k = 0; k < sub.length; k++) {
              projected[k] = fastProject(sub[k].lon, sub[k].lat);
            }
            polylines.push(projected);
          }
        }
      }
      const geom = {
        mode: 'line',
        polylines,
        polygonGroups: [],
        path2d: polylines.length > 0 ? buildPath2DFromPolylines(polylines, false) : null,
      };
      featBucket[mode] = geom;
      return geom;
    }

    const empty = { mode, polylines: [], polygonGroups: [], path2d: null };
    featBucket[mode] = empty;
    return empty;
  }

  /**
   * Compile a feature into a VectorPath (used for SVG features and animated drawProgress < 1).
   */
  _compileFeaturePath(feat, mode = null, vpCache = null) {
    const cache = vpCache ?? this._getViewportCache();
    const resolvedMode = mode
      ?? (feat.kind === 'svg' ? 'svg'
        : feat.polygons ? 'polygon'
          : feat.lines ? 'line'
            : feat.points ? 'point'
              : 'polygon');
    let featBucket = cache.vectorPaths.get(feat);
    if (featBucket && featBucket[resolvedMode]) return featBucket[resolvedMode];
    if (!featBucket) {
      featBucket = {};
      cache.vectorPaths.set(feat, featBucket);
    }

    const segments = [];
    const subpathBreaks = [];
    const closedSubpaths = [];

    if (feat.kind === 'svg') {
      const vb = feat.viewBox || { x: 0, y: 0, width: 1000, height: 500 };
      const scale = Math.min(this.width / Math.max(1e-6, vb.width), this.height / Math.max(1e-6, vb.height));
      const cx = vb.x + vb.width * 0.5;
      const cy = vb.y + vb.height * 0.5;
      const mapPt = (p) => ({
        x: (p.x - cx) * scale,
        y: (p.y - cy) * scale,
      });
      for (const seg of feat.segments) {
        segments.push([mapPt(seg[0]), mapPt(seg[1]), mapPt(seg[2]), mapPt(seg[3])]);
      }
      subpathBreaks.push(...feat.subpathBreaks);
      closedSubpaths.push(...feat.closedSubpaths);
    } else if (resolvedMode === 'line' && feat.lines) {
      const fast = this._compileFastGeoFeature(feat, 'line', cache);
      for (const sub of fast.polylines) {
        if (sub.length < 2) continue;
        subpathBreaks.push(segments.length);
        for (let i = 0; i < sub.length - 1; i++) {
          segments.push(lineSeg(sub[i], sub[i + 1]));
        }
        closedSubpaths.push(false);
      }
      const vp = new VectorPath({
        segments,
        subpathBreaks,
        closedSubpaths,
        stroke: this.riverStroke,
        fill: null,
        strokeWidth: this.riverWidth,
        lineCap: 'round',
        lineJoin: 'round',
      });
      featBucket[resolvedMode] = vp;
      return vp;
    } else if (resolvedMode === 'polygon' && feat.polygons) {
      const fast = this._compileFastGeoFeature(feat, 'polygon', cache);
      for (const ring of fast.polylines) {
        if (ring.length < 3) continue;
        subpathBreaks.push(segments.length);
        for (let i = 0; i < ring.length - 1; i++) {
          segments.push(lineSeg(ring[i], ring[i + 1]));
        }
        const first = ring[0];
        const last = ring[ring.length - 1];
        if (Math.hypot(last.x - first.x, last.y - first.y) > 1e-4) {
          segments.push(lineSeg(last, first));
        }
        closedSubpaths.push(true);
      }
    } else {
      const vp = new VectorPath({
        segments: [],
        subpathBreaks: [],
        closedSubpaths: [],
        stroke: this.cityColor,
        fill: this.cityColor,
        strokeWidth: 0,
      });
      featBucket[resolvedMode] = vp;
      return vp;
    }

    const vp = new VectorPath({
      segments,
      subpathBreaks,
      closedSubpaths,
      stroke: this.landStroke,
      fill: this.landFill,
      fillRule: 'evenodd',
      strokeWidth: this.strokeWidth,
      lineCap: 'round',
      lineJoin: 'round',
    });
    featBucket[resolvedMode] = vp;
    return vp;
  }

  _compileRoutePath(routeSpec, idx, vpCache = null) {
    const cache = vpCache ?? this._getViewportCache();
    const ptsKey = routeSpec.points.map((p) => `${p.lon},${p.lat}`).join(';');
    const key = `${idx}|${routeSpec.geodesic}|${routeSpec.segments}|${ptsKey}`;
    const cached = cache.routes.get(key);
    if (cached) {
      cached.stroke = routeSpec.color;
      cached.strokeWidth = routeSpec.strokeWidth;
      cached.lineDash = routeSpec.lineDash;
      cached.byArcLength = routeSpec.byArcLength;
      return cached;
    }

    let waypoints = [];
    if (routeSpec.geodesic) {
      for (let i = 0; i < routeSpec.points.length - 1; i++) {
        const leg = greatCircleWaypoints(routeSpec.points[i], routeSpec.points[i + 1], routeSpec.segments);
        if (i > 0) leg.shift();
        waypoints.push(...leg);
      }
    } else {
      waypoints = routeSpec.points.slice();
    }

    const segments = [];
    const subpathBreaks = [];
    const closedSubpaths = [];

    if (cache.projOpts.projection === 'orthographic') {
      const clipped = clipOrthographicPolyline(waypoints, cache.projOpts);
      for (const projected of clipped) {
        const cubics = catmullRomToCubicSegments(projected);
        if (cubics.length > 0) {
          subpathBreaks.push(segments.length);
          closedSubpaths.push(false);
          segments.push(...cubics);
        }
      }
    } else {
      const seamCenterLon = (cache.projOpts.projection === 'naturalEarth' || cache.projOpts.projection === 'equalEarth')
        ? cache.projOpts.centerLon
        : 0;
      const subpaths = splitAntimeridianPoints(waypoints, seamCenterLon);
      for (const sub of subpaths) {
        if (sub.length < 2) continue;
        const projected = sub.map((pt) => cache.fastProject(pt.lon, pt.lat));
        const cubics = catmullRomToCubicSegments(projected);
        if (cubics.length > 0) {
          subpathBreaks.push(segments.length);
          closedSubpaths.push(false);
          segments.push(...cubics);
        }
      }
    }

    const vp = new VectorPath({
      segments,
      subpathBreaks,
      closedSubpaths,
      stroke: routeSpec.color,
      fill: null,
      strokeWidth: routeSpec.strokeWidth,
      lineCap: 'round',
      lineJoin: 'round',
      lineDash: routeSpec.lineDash,
      byArcLength: routeSpec.byArcLength,
    });
    cache.routes.set(key, vp);
    return vp;
  }

  _buildFeatureStyleLookup() {
    if (!this.featureStyles || typeof this.featureStyles !== 'object') return null;
    const entries = Object.entries(this.featureStyles);
    if (entries.length === 0) return null;
    const map = new Map();
    for (const [k, v] of entries) {
      if (v && typeof v === 'object') {
        map.set(normalizeNfc(String(k)).toLowerCase(), v);
      }
    }
    return map.size > 0 ? map : null;
  }

  _resolveFeatureStyle(feat, styleLookup) {
    if (!styleLookup || !feat) return null;
    const keys = [feat.id, feat.code, feat.name, feat.nameVi, feat.archipelago];
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (!k) continue;
      const found = styleLookup.get(normalizeNfc(String(k)).toLowerCase());
      if (found) return found;
    }
    return null;
  }

  _isHighlightedFeature(feat, highlightList = null) {
    const list = highlightList ?? this.highlightRegions;
    if (!Array.isArray(list) || list.length === 0) return false;
    const set = new Set(list.map((s) => normalizeNfc(String(s)).toLowerCase()));
    const layer = (feat.layer || '').toLowerCase();
    const isSovereigntyChild = layer === 'island' || layer === 'archipelago';
    return Boolean(
      (feat.id && set.has(feat.id.toLowerCase()))
      || (feat.code && set.has(feat.code.toLowerCase()))
      || (feat.name && set.has(feat.name.toLowerCase()))
      || (feat.nameVi && set.has(feat.nameVi.toLowerCase()))
      || (isSovereigntyChild && feat.parentCode && set.has(feat.parentCode.toLowerCase()))
      || (feat.archipelago && set.has(feat.archipelago.toLowerCase()))
    );
  }

  /**
   * Compute cached interior visual centroid (Pole of Inaccessibility) of a polygon feature's largest ring.
   */
  _getFeatureVisualCentroid(feat, fastGeom, vpCache) {
    const cached = vpCache.centroids.get(feat);
    if (cached !== undefined) return cached;
    if (!fastGeom || !Array.isArray(fastGeom.polygonGroups) || fastGeom.polygonGroups.length === 0) {
      vpCache.centroids.set(feat, null);
      return null;
    }
    let bestRings = null;
    let bestArea = -1;
    for (let i = 0; i < fastGeom.polygonGroups.length; i++) {
      const rings = fastGeom.polygonGroups[i];
      if (!rings || rings.length === 0) continue;
      const area = Math.abs(ringSignedArea(rings[0]));
      if (area > bestArea) {
        bestArea = area;
        bestRings = rings;
      }
    }
    const centroid = bestRings ? computePolygonVisualCentroid(bestRings, 1.5) : null;
    vpCache.centroids.set(feat, centroid);
    return centroid;
  }

  getLocalBounds() {
    return {
      x: normZero(-this.width * 0.5),
      y: normZero(-this.height * 0.5),
      width: normZero(this.width),
      height: normZero(this.height),
    };
  }

  /**
   * Return world-space AABBs for visible inset map panels so VisualAuditor's
   * `auditCompoundSubBounds()` accurately verifies clipping, safe-margin, and zero inset overlap
   * even on off-origin, scaled, or rotated GeoMap2D nodes.
   */
  getAuditSubBounds(_frame = 0) {
    if (!this.visible || this.opacity <= 0.001) return [];
    const resolved = this._resolveInsetRects();
    if (resolved.length === 0) return [];
    const m = this.getWorldMatrix();
    const tp = (x, y) => ({
      x: m[0] * x + m[2] * y + m[4],
      y: m[1] * x + m[3] * y + m[5],
    });
    const out = [];
    for (let i = 0; i < resolved.length; i++) {
      const { spec, rx, ry, rw, rh } = resolved[i];
      const p1 = tp(rx, ry);
      const p2 = tp(rx + rw, ry);
      const p3 = tp(rx + rw, ry + rh);
      const p4 = tp(rx, ry + rh);
      const minX = Math.min(p1.x, p2.x, p3.x, p4.x);
      const minY = Math.min(p1.y, p2.y, p3.y, p4.y);
      const maxX = Math.max(p1.x, p2.x, p3.x, p4.x);
      const maxY = Math.max(p1.y, p2.y, p3.y, p4.y);
      out.push({
        id: `${this.id}_${spec.id}`,
        kind: 'panel',
        ...(spec.title ? { label: spec.title } : {}),
        x: normZero(minX),
        y: normZero(minY),
        width: normZero(maxX - minX),
        height: normZero(maxY - minY),
      });
    }
    return out;
  }

  /**
   * Draw curved graticule meridians and parallels sampled along 3°–5° arc steps.
   */
  _drawGraticule(ctx, vpCache, baseAlpha) {
    const step = this.graticuleStep;
    const { projOpts, fastProject } = vpCache;
    const isOrtho = projOpts.projection === 'orthographic';
    const isPseudoCyl = projOpts.projection === 'naturalEarth' || projOpts.projection === 'equalEarth';
    const isGlobalLon = !isOrtho && (this.bounds.maxLon - this.bounds.minLon) >= 360 - 1e-6;
    const minLon = isOrtho ? -180 : this.bounds.minLon;
    const maxLon = isOrtho ? 180 : this.bounds.maxLon;
    const minLat = isOrtho ? -90 : this.bounds.minLat;
    const maxLat = isOrtho ? 90 : this.bounds.maxLat;
    const arcStepDeg = isOrtho ? 3 : Math.min(4, Math.max(1, step * 0.25));

    ctx.save();
    ctx.strokeStyle = this.graticuleColor;
    ctx.lineWidth = 0.75;
    ctx.globalAlpha = baseAlpha * (isOrtho ? 0.42 : 0.65);
    ctx.beginPath();

    // Meridians (sampled along latitude)
    const startLon = Math.ceil(minLon / step) * step;
    const latRange = Math.max(1e-6, maxLat - minLat);
    const latSamples = Math.max(2, Math.ceil(latRange / arcStepDeg));
    for (let lon = startLon; lon <= maxLon + 1e-9; lon += step) {
      if (isOrtho && lon >= 180 - 1e-9) continue; // avoid duplicating -180/+180 seam on globe
      if (isPseudoCyl && isGlobalLon) {
        if (lon >= 180 - 1e-9 && this.centerLon !== 0) continue;
        // Skip meridian lying right on the centerLon ± 180° seam (already drawn by boundary rim)
        if (Math.abs(Math.abs(wrapLonDeg(lon - projOpts.centerLon)) - 180) < 1e-4) continue;
      }
      const geoLine = new Array(latSamples + 1);
      for (let i = 0; i <= latSamples; i++) {
        geoLine[i] = { lon, lat: lerp(minLat, maxLat, i / latSamples) };
      }
      if (isOrtho) {
        const clipped = clipOrthographicPolyline(geoLine, projOpts);
        for (const poly of clipped) {
          ctx.moveTo(poly[0].x, poly[0].y);
          for (let k = 1; k < poly.length; k++) ctx.lineTo(poly[k].x, poly[k].y);
        }
      } else {
        const p0 = fastProject(geoLine[0].lon, geoLine[0].lat);
        ctx.moveTo(p0.x, p0.y);
        for (let i = 1; i < geoLine.length; i++) {
          const p = fastProject(geoLine[i].lon, geoLine[i].lat);
          ctx.lineTo(p.x, p.y);
        }
      }
    }

    // Parallels (sampled along longitude)
    const startLat = Math.ceil(minLat / step) * step;
    const lonRange = Math.max(1e-6, maxLon - minLon);
    const lonSamples = Math.max(2, Math.ceil(lonRange / arcStepDeg));
    for (let lat = startLat; lat <= maxLat + 1e-9; lat += step) {
      if (isOrtho && Math.abs(lat) >= 89.99) continue;
      if (isOrtho) {
        const geoLine = new Array(lonSamples + 1);
        for (let i = 0; i <= lonSamples; i++) {
          geoLine[i] = { lon: lerp(minLon, maxLon, i / lonSamples), lat };
        }
        const clipped = clipOrthographicPolyline(geoLine, projOpts);
        for (const poly of clipped) {
          ctx.moveTo(poly[0].x, poly[0].y);
          for (let k = 1; k < poly.length; k++) ctx.lineTo(poly[k].x, poly[k].y);
        }
      } else if (isPseudoCyl && isGlobalLon) {
        // Trace smoothly in canonical dLon ∈ [-180, +180] around centerLon (zero horizontal chord!)
        const leftLon = projOpts.centerLon - 180 + 1e-5;
        const rightLon = projOpts.centerLon + 180 - 1e-5;
        const p0 = fastProject(leftLon, lat);
        ctx.moveTo(p0.x, p0.y);
        for (let i = 1; i <= lonSamples; i++) {
          const p = fastProject(lerp(leftLon, rightLon, i / lonSamples), lat);
          ctx.lineTo(p.x, p.y);
        }
      } else if (isPseudoCyl && projOpts.centerLon !== 0) {
        const geoLine = new Array(lonSamples + 1);
        for (let i = 0; i <= lonSamples; i++) {
          geoLine[i] = { lon: lerp(minLon, maxLon, i / lonSamples), lat };
        }
        const subpaths = splitAntimeridianPoints(geoLine, projOpts.centerLon);
        for (const sub of subpaths) {
          if (sub.length < 2) continue;
          const p0 = fastProject(sub[0].lon, sub[0].lat);
          ctx.moveTo(p0.x, p0.y);
          for (let k = 1; k < sub.length; k++) {
            const p = fastProject(sub[k].lon, sub[k].lat);
            ctx.lineTo(p.x, p.y);
          }
        }
      } else {
        const p0 = fastProject(minLon, lat);
        ctx.moveTo(p0.x, p0.y);
        for (let i = 1; i <= lonSamples; i++) {
          const p = fastProject(lerp(minLon, maxLon, i / lonSamples), lat);
          ctx.lineTo(p.x, p.y);
        }
      }
    }

    ctx.stroke();
    ctx.restore();
  }

  _traceBoundaryClip(ctx, boundary) {
    if (boundary.kind === 'circle') {
      ctx.beginPath();
      ctx.arc(boundary.cx, boundary.cy, boundary.radius, 0, Math.PI * 2);
      return true;
    }
    if (boundary.kind === 'polygon' && boundary.points.length >= 3) {
      ctx.beginPath();
      ctx.moveTo(boundary.points[0].x, boundary.points[0].y);
      for (let i = 1; i < boundary.points.length; i++) {
        ctx.lineTo(boundary.points[i].x, boundary.points[i].y);
      }
      ctx.closePath();
      return true;
    }
    return false;
  }

  _drawOceanDiscAndRim(ctx, boundary, baseAlpha, phase) {
    if (boundary.kind !== 'circle' && boundary.kind !== 'polygon') return;
    if (phase === 'fill') {
      if (!this.oceanFill) return;
      ctx.save();
      this._traceBoundaryClip(ctx, boundary);
      if (boundary.kind === 'circle' && typeof ctx.createRadialGradient === 'function') {
        const r = boundary.radius;
        const grad = ctx.createRadialGradient(-r * 0.25, -r * 0.25, r * 0.08, 0, 0, r);
        grad.addColorStop(0, '#141720');
        grad.addColorStop(0.75, this.oceanFill);
        grad.addColorStop(1, '#050608');
        ctx.fillStyle = grad;
      } else {
        ctx.fillStyle = this.oceanFill;
      }
      ctx.globalAlpha = baseAlpha;
      ctx.fill();
      ctx.restore();
    } else if (phase === 'rim') {
      if (this.rimWidth <= 0) return;
      const stroke = this.rimColor ?? (this.borderColor || PALETTE.inkDim);
      if (!stroke) return;
      ctx.save();
      this._traceBoundaryClip(ctx, boundary);
      ctx.strokeStyle = stroke;
      ctx.lineWidth = this.rimWidth;
      ctx.globalAlpha = baseAlpha * 0.85;
      ctx.stroke();
      ctx.restore();
    }
  }

  _resolveInsetRects() {
    const hw = this.width * 0.5;
    const hh = this.height * 0.5;
    const gap = 12;
    const entries = [];

    for (let i = 0; i < this.insets.length; i++) {
      const ins = this.insets[i];
      if (!ins || ins.visible === false) continue;
      if (ins.rect) {
        entries.push({
          spec: ins,
          isManual: true,
          rx: ins.rect.x,
          ry: ins.rect.y,
          rw: ins.rect.width,
          rh: ins.rect.height,
        });
      } else {
        const maxW = Math.max(20, this.width - ins.margin * 2);
        const maxH = Math.max(20, this.height - ins.margin * 2);
        entries.push({
          spec: ins,
          isManual: false,
          pos: ins.position || 'top-right',
          margin: ins.margin,
          rx: 0,
          ry: 0,
          rw: Math.min(ins.width, maxW),
          rh: Math.min(ins.height, maxH),
        });
      }
    }

    const autoEntries = entries.filter((e) => !e.isManual);
    if (autoEntries.length > 0) {
      // 1. Prevent vertical overlap between opposing corners on the same side (top+bottom)
      const scaleVerticalSide = (sideCorners) => {
        const sideItems = autoEntries.filter((e) => sideCorners.includes(e.pos));
        if (sideItems.length <= 1) return;
        const topItems = sideItems.filter((e) => e.pos.startsWith('top-'));
        const botItems = sideItems.filter((e) => e.pos.startsWith('bottom-'));
        const topMargin = topItems.length > 0
          ? Math.max(...topItems.map((e) => e.margin))
          : Math.max(...botItems.map((e) => e.margin));
        const botMargin = botItems.length > 0
          ? Math.max(...botItems.map((e) => e.margin))
          : Math.max(...topItems.map((e) => e.margin));
        const availH = Math.max(10, this.height - topMargin - botMargin - (sideItems.length - 1) * gap);
        const sumH = sideItems.reduce((acc, e) => acc + e.rh, 0);
        if (sumH > availH) {
          const sy = availH / sumH;
          for (const e of sideItems) {
            e.rh = e.rh * sy;
          }
        }
      };
      scaleVerticalSide(['top-left', 'bottom-left']);
      scaleVerticalSide(['top-right', 'bottom-right']);

      // 2. Prevent horizontal overlap between opposing sides (left vs right)
      const leftItems = autoEntries.filter((e) => e.pos.endsWith('-left'));
      const rightItems = autoEntries.filter((e) => e.pos.endsWith('-right'));
      if (leftItems.length > 0 && rightItems.length > 0) {
        const maxLeftW = Math.max(...leftItems.map((e) => e.rw));
        const maxRightW = Math.max(...rightItems.map((e) => e.rw));
        const leftMargin = Math.max(...leftItems.map((e) => e.margin));
        const rightMargin = Math.max(...rightItems.map((e) => e.margin));
        const availW = Math.max(10, this.width - leftMargin - rightMargin - gap);
        if (maxLeftW + maxRightW > availW) {
          const sx = availW / (maxLeftW + maxRightW);
          for (const e of leftItems) e.rw = e.rw * sx;
          for (const e of rightItems) e.rw = e.rw * sx;
        }
      }

      // 3. Assign final coordinates per corner with gap stacking
      const cornerStackY = {
        'top-right': 0,
        'bottom-right': 0,
        'top-left': 0,
        'bottom-left': 0,
      };
      for (const e of autoEntries) {
        const ins = e.spec;
        const pos = e.pos;
        const stackOff = cornerStackY[pos] ?? 0;
        if (pos === 'top-left') {
          e.rx = -hw + ins.margin + ins.offsetX;
          e.ry = -hh + ins.margin + stackOff + ins.offsetY;
        } else if (pos === 'bottom-left') {
          e.rx = -hw + ins.margin + ins.offsetX;
          e.ry = hh - ins.margin - e.rh - stackOff + ins.offsetY;
        } else if (pos === 'bottom-right') {
          e.rx = hw - ins.margin - e.rw + ins.offsetX;
          e.ry = hh - ins.margin - e.rh - stackOff + ins.offsetY;
        } else {
          e.rx = hw - ins.margin - e.rw + ins.offsetX;
          e.ry = -hh + ins.margin + stackOff + ins.offsetY;
        }
        if (pos in cornerStackY) {
          cornerStackY[pos] += e.rh + gap;
        }
      }
    }

    return entries.map(({ spec, rx, ry, rw, rh }) => ({
      spec,
      rx: normZero(rx),
      ry: normZero(ry),
      rw: normZero(rw),
      rh: normZero(rh),
    }));
  }

  _drawInsets(ctx, resolvedInsets, activeFeatures, baseAlpha, labelFontFamily, styleLookup = null) {
    if (!resolvedInsets || resolvedInsets.length === 0) return;
    const hw = this.width * 0.5;
    const hh = this.height * 0.5;
    const useNativePath2D = isRealCanvas2DCtx(ctx);

    for (let idx = 0; idx < resolvedInsets.length; idx++) {
      const { spec, rx, ry, rw, rh } = resolvedInsets[idx];

      // 1. Optional subtle dashed connector line from main map archipelago box to inset panel
      if (spec.connector) {
        const connCfg = typeof spec.connector === 'object' ? spec.connector : {};
        const srcBounds = connCfg.sourceBounds ?? spec.bounds;
        const intersectsMainBounds = this.projection === 'orthographic'
          || !(
            srcBounds.maxLon < this.bounds.minLon
            || srcBounds.minLon > this.bounds.maxLon
            || srcBounds.maxLat < this.bounds.minLat
            || srcBounds.minLat > this.bounds.maxLat
          );
        if (intersectsMainBounds) {
          const tl = this.project(srcBounds.minLon, srcBounds.maxLat);
          const br = this.project(srcBounds.maxLon, srcBounds.minLat);
          const isVis = (tl.visible !== false) && (br.visible !== false);
          if (isVis) {
            const rawX0 = Math.min(tl.x, br.x);
            const rawX1 = Math.max(tl.x, br.x);
            const rawY0 = Math.min(tl.y, br.y);
            const rawY1 = Math.max(tl.y, br.y);
            const inViewport = !(rawX1 < -hw || rawX0 > hw || rawY1 < -hh || rawY0 > hh);
            if (inViewport) {
              const sx0 = clamp(rawX0, -hw + 4, hw - 4);
              const sy0 = clamp(rawY0, -hh + 4, hh - 4);
              const sx1 = clamp(rawX1, -hw + 4, hw - 4);
              const sy1 = clamp(rawY1, -hh + 4, hh - 4);
              const sCx = (sx0 + sx1) * 0.5;
              const sCy = (sy0 + sy1) * 0.5;
              const iCx = rx + rw * 0.5;
              const iCy = ry + rh * 0.5;

              const startX = iCx >= sCx ? sx1 : sx0;
              const startY = clamp(iCy, sy0, sy1);
              const endX = iCx >= sCx ? rx : rx + rw;
              const endY = clamp(sCy, ry + Math.min(18, rh * 0.25), ry + rh - Math.min(18, rh * 0.25));

              if (Math.hypot(endX - startX, endY - startY) > 6) {
                const connOpacity = clamp(finiteOr(connCfg.opacity, 0.48), 0, 1);
                ctx.save();
                ctx.strokeStyle = connCfg.color ?? spec.borderColor ?? spec.highlightStroke ?? this.highlightStroke ?? PALETTE.inkDim;
                ctx.lineWidth = Math.max(0.2, finiteOr(connCfg.lineWidth, 1.0));
                ctx.globalAlpha = baseAlpha * connOpacity;
                ctx.setLineDash(Array.isArray(connCfg.lineDash) ? connCfg.lineDash : [3, 3]);
                ctx.beginPath();
                ctx.moveTo(startX, startY);
                ctx.lineTo(endX, endY);
                ctx.stroke();
                ctx.setLineDash([]);
                ctx.restore();
              }
            }
          }
        }
      }

      // 2. Inset panel container & clipped zoomed map rendering
      ctx.save();
      ctx.beginPath();
      ctx.rect(rx, ry, rw, rh);
      ctx.clip();

      // Backdrop
      if (spec.bgColor) {
        ctx.fillStyle = spec.bgColor;
        ctx.globalAlpha = baseAlpha * 0.94;
        ctx.fillRect(rx, ry, rw, rh);
      }

      const titleFontSize = Math.max(11, Math.round(this.fontSize * 0.8));
      const headerH = spec.title ? Math.max(24, Math.round(titleFontSize * 2.0)) : 0;
      const mapX = rx;
      const mapY = ry + headerH;
      const mapW = rw;
      const mapH = Math.max(20, rh - headerH);

      const insetBounds = fitBoundsAspect(spec.bounds, mapW, mapH, spec.projection, 0.08);
      const insetProjOpts = {
        width: mapW,
        height: mapH,
        projection: spec.projection,
        bounds: insetBounds,
        centerLon: 0,
        centerLat: 0,
        roll: 0,
        globeScale: 0.94,
      };
      const insetProject = createFastProjector(insetProjOpts);

      ctx.save();
      ctx.beginPath();
      ctx.rect(mapX, mapY, mapW, mapH);
      ctx.clip();
      ctx.translate(mapX + mapW * 0.5, mapY + mapH * 0.5);

      const ihw = mapW * 0.5;
      const ihh = mapH * 0.5;

      // 2a. Fine inset graticule
      if (spec.graticule) {
        const gStep = spec.graticuleStep;
        ctx.save();
        ctx.strokeStyle = this.graticuleColor;
        ctx.lineWidth = 0.6;
        ctx.globalAlpha = baseAlpha * 0.34;
        ctx.beginPath();
        const sLon = Math.ceil(insetBounds.minLon / gStep) * gStep;
        for (let lon = sLon; lon <= insetBounds.maxLon + 1e-9; lon += gStep) {
          const p0 = insetProject(lon, insetBounds.minLat);
          const p1 = insetProject(lon, insetBounds.maxLat);
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
        }
        const sLat = Math.ceil(insetBounds.minLat / gStep) * gStep;
        for (let lat = sLat; lat <= insetBounds.maxLat + 1e-9; lat += gStep) {
          const p0 = insetProject(insetBounds.minLon, lat);
          const p1 = insetProject(insetBounds.maxLon, lat);
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
        }
        ctx.stroke();
        ctx.restore();
      }

      // Filter features for inset
      const insetLayerSet = Array.isArray(spec.layers) && spec.layers.length > 0 ? new Set(spec.layers) : null;
      const insetHl = spec.highlightRegions ?? this.highlightRegions;
      const insetHlStroke = spec.highlightStroke ?? this.highlightStroke;
      const insetArchStroke = spec.archipelagoStroke ?? this.archipelagoStroke ?? this.landStroke;
      const sourceList = insetLayerSet
        ? this._features.filter((f) => insetLayerSet.has((f.layer || '').toLowerCase()))
        : activeFeatures;

      const ringOverlapsInset = (ring) => {
        let rMinLon = Infinity;
        let rMaxLon = -Infinity;
        let rMinLat = Infinity;
        let rMaxLat = -Infinity;
        for (let i = 0; i < ring.length; i++) {
          const pt = ring[i];
          if (pt.lon < rMinLon) rMinLon = pt.lon;
          if (pt.lon > rMaxLon) rMaxLon = pt.lon;
          if (pt.lat < rMinLat) rMinLat = pt.lat;
          if (pt.lat > rMaxLat) rMaxLat = pt.lat;
        }
        return (
          rMaxLon >= insetBounds.minLon - 0.5
          && rMinLon <= insetBounds.maxLon + 0.5
          && rMaxLat >= insetBounds.minLat - 0.5
          && rMinLat <= insetBounds.maxLat + 0.5
        );
      };

      // 2b. Polygons inside inset
      for (const feat of sourceList) {
        if (!feat.polygons) continue;
        const layer = (feat.layer || '').toLowerCase();
        if (layer === 'archipelago') continue;
        const style = this._resolveFeatureStyle(feat, styleLookup);
        const styleOpacity = style?.opacity !== undefined && Number.isFinite(Number(style.opacity))
          ? clamp(Number(style.opacity), 0, 1)
          : 1;
        if (styleOpacity <= 0.001) continue;
        const rings2d = [];
        for (const poly of feat.polygons) {
          for (const ring of poly) {
            if (!ringOverlapsInset(ring)) continue;
            const subRings = splitAntimeridianRing(ring, 0);
            for (const sub of subRings) {
              if (sub.length >= 3) {
                rings2d.push(sub.map((pt) => insetProject(pt.lon, pt.lat)));
              }
            }
          }
        }
        if (rings2d.length === 0) continue;
        const hl = this._isHighlightedFeature(feat, insetHl);
        const targetFill = style?.fill !== undefined ? style.fill : (hl ? this.highlightFill : this.landFill);
        const targetStroke = style?.stroke !== undefined ? style.stroke : (hl ? insetHlStroke : this.landStroke);
        const targetStrokeWidth = style?.strokeWidth !== undefined && Number.isFinite(Number(style.strokeWidth))
          ? Math.max(0, Number(style.strokeWidth))
          : Math.max(0.8, this.strokeWidth * 0.85);
        ctx.save();
        ctx.globalAlpha = baseAlpha * styleOpacity;
        if (useNativePath2D) {
          const p2d = buildPath2DFromPolylines(rings2d, true);
          if (p2d) {
            if (targetFill) {
              ctx.fillStyle = targetFill;
              ctx.fill(p2d, 'evenodd');
            }
            if (targetStroke && targetStrokeWidth > 0) {
              ctx.strokeStyle = targetStroke;
              ctx.lineWidth = targetStrokeWidth;
              ctx.stroke(p2d);
            }
          }
        } else {
          tracePolylinesOnCtx(ctx, rings2d, true);
          if (targetFill) {
            ctx.fillStyle = targetFill;
            ctx.fill('evenodd');
          }
          if (targetStroke && targetStrokeWidth > 0) {
            ctx.strokeStyle = targetStroke;
            ctx.lineWidth = targetStrokeWidth;
            ctx.stroke();
          }
        }
        ctx.restore();
      }

      // 2c. Collect island / archipelago points inside inset
      const islandItems = [];
      const priorityIndex = new Map();
      if (Array.isArray(spec.islandLabelIds)) {
        spec.islandLabelIds.forEach((k, i) => priorityIndex.set(k, i));
      }

      for (let fIdx = 0; fIdx < sourceList.length; fIdx++) {
        const feat = sourceList[fIdx];
        const layer = (feat.layer || '').toLowerCase();
        if (layer !== 'archipelago' && layer !== 'island') continue;
        if (spec.archipelago && feat.archipelago && feat.archipelago.toLowerCase() !== spec.archipelago) continue;
        const hl = this._isHighlightedFeature(feat, insetHl);
        const featStyle = this._resolveFeatureStyle(feat, styleLookup);
        const featStyleOpacity = featStyle?.opacity !== undefined && Number.isFinite(Number(featStyle.opacity))
          ? clamp(Number(featStyle.opacity), 0, 1)
          : 1;
        if (featStyleOpacity <= 0.001) continue;
        const dotColor = featStyle?.fill !== undefined
          ? featStyle.fill
          : (featStyle?.stroke !== undefined ? featStyle.stroke : (hl ? insetHlStroke : insetArchStroke));
        if (!dotColor) continue;
        const idLow = (feat.id || '').toLowerCase();
        const nameLow = (feat.name || '').toLowerCase();
        const prio = priorityIndex.has(idLow)
          ? priorityIndex.get(idLow)
          : (priorityIndex.has(nameLow) ? priorityIndex.get(nameLow) : 1000 + fIdx);

        const pushPointItem = (lon, lat, labelName) => {
          if (lon < insetBounds.minLon || lon > insetBounds.maxLon || lat < insetBounds.minLat || lat > insetBounds.maxLat) return;
          const pt = insetProject(lon, lat);
          islandItems.push({
            pt,
            name: normalizeNfc(labelName || ''),
            dotColor,
            highlighted: hl,
            isPriority: prio < 1000,
            prio,
          });
        };

        if (Array.isArray(feat.points)) {
          for (const gPt of feat.points) {
            pushPointItem(gPt.lon, gPt.lat, feat.points.length === 1 ? (feat.nameVi || feat.name) : '');
          }
        } else if (Array.isArray(feat.polygons)) {
          const outer = feat.polygons[0]?.[0];
          if (outer && outer.length > 0) {
            let sLon = 0;
            let sLat = 0;
            for (const p of outer) { sLon += p.lon; sLat += p.lat; }
            pushPointItem(sLon / outer.length, sLat / outer.length, feat.nameVi || feat.name);
          }
        }
      }

      // Draw island dots (outer ring on priority islands)
      for (const item of islandItems) {
        const r = item.isPriority ? 2.8 : 2.0;
        ctx.save();
        if (item.isPriority) {
          ctx.strokeStyle = item.dotColor;
          ctx.lineWidth = 1.0;
          ctx.globalAlpha = baseAlpha * 0.5;
          ctx.beginPath();
          ctx.arc(item.pt.x, item.pt.y, r + 2.6, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.fillStyle = item.dotColor;
        ctx.globalAlpha = baseAlpha * (item.isPriority ? 1.0 : 0.82);
        ctx.beginPath();
        ctx.arc(item.pt.x, item.pt.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // 2d. Collision-free island labels inside inset
      if (spec.showIslandLabels && spec.maxIslandLabels > 0 && typeof ctx.fillText === 'function') {
        const lblFontSize = Math.max(10, Math.round(this.fontSize * 0.72));
        const sorted = islandItems
          .filter((it) => it.name && it.name.length > 0)
          .sort((a, b) => a.prio - b.prio);

        const insetPlacer = createLabelPlacer(-ihw + 4, -ihh + 3, ihw - 4, ihh - 3, 1.5);
        // Reserve exact dot footprints (extraPad = 0) so labels avoid covering dots without self-colliding
        for (const it of sorted) {
          if (it.isPriority) {
            insetPlacer.reserve(it.pt.x - 2.5, it.pt.y - 2.5, it.pt.x + 2.5, it.pt.y + 2.5, 0);
          }
        }

        ctx.save();
        ctx.font = `500 ${lblFontSize}px ${labelFontFamily}`;
        let placedCount = 0;
        for (const it of sorted) {
          if (placedCount >= spec.maxIslandLabels) break;
          const w = measureLabelWidth(ctx, it.name, lblFontSize);
          const h = lblFontSize * 1.15;
          const dx = 7;
          const dy = 7;
          const cands = [
            { x: it.pt.x + dx, y: it.pt.y, w, h, align: 'left', baseline: 'middle' },
            { x: it.pt.x - dx, y: it.pt.y, w, h, align: 'right', baseline: 'middle' },
            { x: it.pt.x, y: it.pt.y - dy, w, h, align: 'center', baseline: 'bottom' },
            { x: it.pt.x, y: it.pt.y + dy, w, h, align: 'center', baseline: 'top' },
            { x: it.pt.x + dx, y: it.pt.y - dy, w, h, align: 'left', baseline: 'bottom' },
            { x: it.pt.x - dx, y: it.pt.y + dy, w, h, align: 'right', baseline: 'top' },
          ];
          const chosen = insetPlacer.tryPlace(cands);
          if (!chosen) continue;
          placedCount++;
          ctx.textAlign = chosen.align;
          ctx.textBaseline = chosen.baseline;
          if (spec.bgColor && typeof ctx.strokeText === 'function') {
            ctx.strokeStyle = spec.bgColor;
            ctx.lineWidth = 2.6;
            ctx.lineJoin = 'round';
            ctx.globalAlpha = baseAlpha * 0.85;
            ctx.strokeText(it.name, chosen.x, chosen.y);
          }
          ctx.fillStyle = it.isPriority ? PALETTE.inkPure : this.labelColor;
          ctx.globalAlpha = baseAlpha * (it.isPriority ? 0.95 : 0.82);
          ctx.fillText(it.name, chosen.x, chosen.y);
        }
        ctx.restore();
      }

      ctx.restore(); // end map sub-area

      // 2e. Crisp Obsidian header bar + NFC title
      if (headerH > 0) {
        ctx.save();
        ctx.fillStyle = '#11131A';
        ctx.globalAlpha = baseAlpha * 0.96;
        ctx.fillRect(rx, ry, rw, headerH);

        ctx.strokeStyle = spec.borderColor ?? this.borderColor ?? PALETTE.inkFaint;
        ctx.lineWidth = 0.75;
        ctx.globalAlpha = baseAlpha * 0.6;
        ctx.beginPath();
        ctx.moveTo(rx, ry + headerH);
        ctx.lineTo(rx + rw, ry + headerH);
        ctx.stroke();

        if (typeof ctx.fillText === 'function') {
          ctx.font = `600 ${titleFontSize}px ${labelFontFamily}`;
          const titleW = measureLabelWidth(ctx, spec.title, titleFontSize);
          ctx.fillStyle = spec.titleColor ?? PALETTE.inkPure;
          ctx.globalAlpha = baseAlpha * 0.96;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(spec.title, rx + 8, ry + headerH * 0.5);

          if (spec.badge) {
            const badgeFontSize = Math.max(9, titleFontSize - 2);
            ctx.font = `400 ${badgeFontSize}px ${resolveFontFamily('mono')}`;
            ctx.fillStyle = PALETTE.inkMuted;
            ctx.globalAlpha = baseAlpha * 0.82;
            ctx.textAlign = 'right';
            ctx.textBaseline = 'middle';
            const badgeW = measureLabelWidth(ctx, spec.badge, badgeFontSize);
            if (titleW + badgeW + 22 <= rw) {
              ctx.fillText(spec.badge, rx + rw - 8, ry + headerH * 0.5);
            }
          }
        }
        ctx.restore();
      }

      // 2f. Inset outer frame border
      if (spec.borderWidth > 0) {
        ctx.save();
        ctx.strokeStyle = spec.borderColor ?? spec.highlightStroke ?? this.borderColor ?? PALETTE.inkDim;
        ctx.lineWidth = spec.borderWidth;
        ctx.globalAlpha = baseAlpha * 0.88;
        ctx.strokeRect(rx + 0.5, ry + 0.5, Math.max(0, rw - 1), Math.max(0, rh - 1));
        ctx.restore();
      }

      ctx.restore(); // end panel clip
    }
  }

  /**
   * Deterministic Haversine km scale bar auto-snapped to nice 1-2-5 km steps at map center.
   */
  _drawScaleBar(ctx, baseAlpha, labelPlacer, labelFontFamily) {
    if (!this.showScaleBar) return;
    const cfg = typeof this.showScaleBar === 'object' ? this.showScaleBar : {};
    const maxWidthPx = Math.max(48, finiteOr(cfg.maxWidthPx, 136));

    let halfPx = Math.min(50, this.width * 0.12);
    let pL = this.unproject(-halfPx, 0);
    let pR = this.unproject(halfPx, 0);
    if (!pL || !pR) {
      halfPx = 10;
      pL = this.unproject(-halfPx, 0);
      pR = this.unproject(halfPx, 0);
    }
    if (!pL || !pR) return;
    const spanPx = halfPx * 2;
    const sampleDistKm = haversineDistanceKm(pL, pR);
    if (!Number.isFinite(sampleDistKm) || sampleDistKm <= 1e-6 || spanPx <= 0) return;

    const kmPerPx = sampleDistKm / spanPx;
    let chosenKm = null;
    for (let i = 0; i < SCALE_BAR_NICE_KM.length; i++) {
      const km = SCALE_BAR_NICE_KM[i];
      if (km / kmPerPx <= maxWidthPx) {
        chosenKm = km;
      } else {
        break;
      }
    }
    if (chosenKm === null) return;
    const barPx = chosenKm / kmPerPx;
    if (!Number.isFinite(barPx) || barPx < 24 || barPx > maxWidthPx + 1e-6) return;
    const hw = this.width * 0.5;
    const hh = this.height * 0.5;
    const margin = finiteOr(cfg.margin, 16);
    const pos = cfg.position ?? 'bottom-left';
    const boxW = barPx + 24;
    const boxH = 30;

    let bx;
    let by;
    if (pos === 'bottom-right') {
      bx = hw - margin - boxW;
      by = hh - margin - boxH;
    } else if (pos === 'top-left') {
      bx = -hw + margin;
      by = -hh + margin;
    } else if (pos === 'top-right') {
      bx = hw - margin - boxW;
      by = -hh + margin;
    } else {
      bx = -hw + margin;
      by = hh - margin - boxH;
    }

    labelPlacer.reserve(bx, by, bx + boxW, by + boxH);

    const barX = bx + 10;
    const barY = by + 18;
    const barH = 4;
    const fg = cfg.color ?? PALETTE.ink;

    ctx.save();
    if (cfg.bgColor !== null) {
      ctx.fillStyle = cfg.bgColor ?? 'rgba(10, 11, 15, 0.78)';
      ctx.globalAlpha = baseAlpha * 0.9;
      ctx.fillRect(bx, by, boxW, boxH);
    }

    // Two-segment monochrome scale bar
    ctx.strokeStyle = fg;
    ctx.fillStyle = fg;
    ctx.lineWidth = 1;
    ctx.globalAlpha = baseAlpha * 0.9;
    ctx.fillRect(barX, barY, barPx * 0.5, barH);
    ctx.strokeRect(barX, barY, barPx, barH);

    // End ticks
    ctx.beginPath();
    ctx.moveTo(barX, barY - 3);
    ctx.lineTo(barX, barY + barH);
    ctx.moveTo(barX + barPx * 0.5, barY - 2);
    ctx.lineTo(barX + barPx * 0.5, barY + barH);
    ctx.moveTo(barX + barPx, barY - 3);
    ctx.lineTo(barX + barPx, barY + barH);
    ctx.stroke();

    if (typeof ctx.fillText === 'function') {
      const lblSize = Math.max(10, Math.round(this.fontSize * 0.68));
      const formattedKm = chosenKm >= 1000
        ? `${chosenKm.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')} km`
        : `${chosenKm} km`;
      ctx.font = `500 ${lblSize}px ${resolveFontFamily('mono')}`;
      ctx.fillStyle = fg;
      ctx.globalAlpha = baseAlpha * 0.92;
      ctx.textBaseline = 'bottom';
      ctx.textAlign = 'left';
      ctx.fillText('0', barX, barY - 4);
      ctx.textAlign = 'right';
      ctx.fillText(formattedKm, barX + barPx, barY - 4);
    }
    ctx.restore();
    void labelFontFamily;
  }

  /**
   * Minimalist Obsidian editorial compass rose (`N` arrow rotated by `-roll` on orthographic).
   */
  _drawCompassRose(ctx, baseAlpha, labelPlacer, labelFontFamily) {
    if (!this.showCompassRose) return;
    const cfg = typeof this.showCompassRose === 'object' ? this.showCompassRose : {};
    const r = Number.isFinite(Number(cfg.size)) ? Math.max(12, Number(cfg.size)) : 18;
    const margin = Number.isFinite(Number(cfg.margin)) ? Number(cfg.margin) : 18;
    const pos = cfg.position ?? 'top-left';
    const hw = this.width * 0.5;
    const hh = this.height * 0.5;

    let cx;
    let cy;
    if (pos === 'top-right') {
      cx = hw - margin - r - 6;
      cy = -hh + margin + r + 10;
    } else if (pos === 'bottom-left') {
      cx = -hw + margin + r + 6;
      cy = hh - margin - r - 6;
    } else if (pos === 'bottom-right') {
      cx = hw - margin - r - 6;
      cy = hh - margin - r - 6;
    } else {
      cx = -hw + margin + r + 6;
      cy = -hh + margin + r + 10;
    }

    labelPlacer.reserve(cx - r - 6, cy - r - 14, cx + r + 6, cy + r + 6);

    const color = cfg.color ?? PALETTE.ink;
    const rollRad = this.projection === 'orthographic' ? -this.roll * DEG2RAD : 0;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rollRad);

    // Subtle outer ring
    ctx.strokeStyle = PALETTE.inkDim;
    ctx.lineWidth = 0.9;
    ctx.globalAlpha = baseAlpha * 0.55;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.stroke();

    // Subtle crosshair ticks
    ctx.beginPath();
    ctx.moveTo(-r * 0.65, 0);
    ctx.lineTo(r * 0.65, 0);
    ctx.moveTo(0, r * 0.15);
    ctx.lineTo(0, r * 0.72);
    ctx.stroke();

    // Crisp North needle
    ctx.fillStyle = color;
    ctx.globalAlpha = baseAlpha * 0.92;
    ctx.beginPath();
    ctx.moveTo(0, -r * 0.85);
    ctx.lineTo(r * 0.28, r * 0.08);
    ctx.lineTo(0, -r * 0.12);
    ctx.lineTo(-r * 0.28, r * 0.08);
    ctx.closePath();
    ctx.fill();

    if (typeof ctx.fillText === 'function') {
      const fSize = Math.max(10, Math.round(r * 0.62));
      ctx.font = `700 ${fSize}px ${labelFontFamily}`;
      ctx.fillStyle = color;
      ctx.globalAlpha = baseAlpha * 0.95;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText('N', 0, -r - 2);
    }

    ctx.restore();
  }

  /**
   * Coordinate graticule labels (`105°E`, `15°N`, etc.) along the frame edges / outer globe horizon rim.
   */
  _drawGraticuleLabels(ctx, vpCache, baseAlpha, labelPlacer) {
    if (!this.showGraticuleLabels || typeof ctx.fillText !== 'function') return;
    const cfg = typeof this.showGraticuleLabels === 'object' ? this.showGraticuleLabels : {};
    const step = this.graticuleStep;
    const fontSize = Math.max(9, finiteOr(cfg.fontSize, Math.max(10, Math.round(this.fontSize * 0.68))));
    const color = cfg.color ?? PALETTE.inkMuted;
    const monoFont = resolveFontFamily('mono');
    const hw = this.width * 0.5;
    const hh = this.height * 0.5;
    const isOrtho = this.projection === 'orthographic';
    const isPseudoCyl = this.projection === 'naturalEarth' || this.projection === 'equalEarth';

    ctx.save();
    ctx.font = `400 ${fontSize}px ${monoFont}`;
    ctx.fillStyle = color;
    ctx.globalAlpha = baseAlpha * 0.72;

    if (isOrtho) {
      const r = vpCache.boundary.radius;
      const rimDist = r + 8;
      const projOpts = vpCache.projOpts;
      const phi0 = this.centerLat * DEG2RAD;
      const sinPhi0 = Math.sin(phi0);
      const cosPhi0 = Math.cos(phi0);

      // Outer-rim placer shares all existing reservations from labelPlacer while permitting placement up to frame edges
      const rimPlacer = createLabelPlacer(-hw + 2, -hh + 2, hw - 2, hh - 2, 2);
      for (let b = 0; b < labelPlacer.boxes.length; b++) {
        rimPlacer.boxes.push(labelPlacer.boxes[b]);
      }

      const boxOutsideDisc = (c) => {
        const x0 = c.align === 'center' ? c.x - c.w * 0.5 : (c.align === 'right' ? c.x - c.w : c.x);
        const x1 = c.align === 'center' ? c.x + c.w * 0.5 : (c.align === 'right' ? c.x : c.x + c.w);
        const y0 = c.baseline === 'top' ? c.y : (c.baseline === 'bottom' ? c.y - c.h : c.y - c.h * 0.5);
        const y1 = c.baseline === 'top' ? c.y + c.h : (c.baseline === 'bottom' ? c.y : c.y + c.h * 0.5);
        const nearX = clamp(0, x0, x1);
        const nearY = clamp(0, y0, y1);
        return Math.hypot(nearX, nearY) >= r + 2;
      };

      const placeRimLabel = (ux, uy, txt) => {
        const len = Math.hypot(ux, uy);
        if (len < 1e-6) return false;
        const sx = ux / len;
        const sy = -uy / len;
        const lx = sx * rimDist;
        const ly = sy * rimDist;
        const w = measureLabelWidth(ctx, txt, fontSize);
        const h = fontSize * 1.1;
        const align = sx > 0.15 ? 'left' : (sx < -0.15 ? 'right' : 'center');
        const baseline = sy > 0.15 ? 'top' : (sy < -0.15 ? 'bottom' : 'middle');
        const cand = { x: lx, y: ly, w, h, align, baseline };
        if (!boxOutsideDisc(cand)) return false;
        const placed = rimPlacer.tryPlace([cand]);
        if (!placed) return false;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 0.8;
        ctx.globalAlpha = baseAlpha * 0.45;
        ctx.beginPath();
        ctx.moveTo(sx * r, sy * r);
        ctx.lineTo(sx * (r + 4), sy * (r + 4));
        ctx.stroke();
        ctx.restore();
        ctx.textAlign = placed.align;
        ctx.textBaseline = placed.baseline;
        ctx.fillText(txt, placed.x, placed.y);
        return true;
      };

      // 1. Parallels at their exact horizon-rim intersection angle (prefer west rim, fallback to east rim)
      if (cosPhi0 > 1e-6) {
        for (let lat = -90 + step; lat <= 90 - step; lat += step) {
          const phi = lat * DEG2RAD;
          const cosPhi = Math.cos(phi);
          if (cosPhi < 1e-6) continue;
          const cosDLam = -(sinPhi0 * Math.sin(phi)) / (cosPhi0 * cosPhi);
          if (Math.abs(cosDLam) > 1 - 1e-7) continue;
          const dLamDeg = Math.acos(clamp(cosDLam, -1, 1)) * RAD2DEG;
          const txt = formatLatTick(lat);
          const vW = orthographicUnitVec(this.centerLon - dLamDeg, lat, projOpts);
          if (!placeRimLabel(vW.x, vW.y, txt)) {
            const vE = orthographicUnitVec(this.centerLon + dLamDeg, lat, projOpts);
            placeRimLabel(vE.x, vE.y, txt);
          }
        }
      }

      // 2. Meridians at their exact horizon-rim intersection angle (works cleanly at ALL latitudes incl. ±90° polar!)
      for (let lon = -180; lon < 180; lon += step) {
        const dLam = (lon - this.centerLon) * DEG2RAD;
        const a = sinPhi0;
        const b = cosPhi0 * Math.cos(dLam);
        if (Math.hypot(a, b) < 1e-7) continue;
        let phiH;
        if (Math.abs(a) < 1e-7) {
          // Equatorial view: meridians meet at the poles; label central visible meridian cleanly at bottom pole
          if (b <= 0) continue;
          phiH = -Math.PI * 0.5;
        } else {
          phiH = a > 0 ? Math.atan2(-b, a) : Math.atan2(b, -a);
        }
        const v = orthographicUnitVec(lon, phiH * RAD2DEG, projOpts);
        placeRimLabel(v.x, v.y, formatLonTick(lon));
      }

      ctx.restore();
      return;
    }

    const { minLon, maxLon, minLat, maxLat } = this.bounds;
    const isGlobalLon = (maxLon - minLon) >= 360 - 1e-6;
    const startLon = Math.ceil(minLon / step) * step;
    for (let lon = startLon; lon <= maxLon + 1e-9; lon += step) {
      if (isPseudoCyl && isGlobalLon) {
        if (lon >= 180 - 1e-9 && this.centerLon !== 0) continue;
        if (Math.abs(Math.abs(wrapLonDeg(lon - this.centerLon)) - 180) < 1e-4) continue;
      }
      const pt = vpCache.fastProject(lon, minLat);
      const txt = formatLonTick(lon);
      const w = measureLabelWidth(ctx, txt, fontSize);
      const yPos = Math.min(hh - 10, pt.y - 6);
      const placed = labelPlacer.tryPlace([
        { x: clamp(pt.x, -hw + w * 0.5 + 10, hw - w * 0.5 - 10), y: yPos, w, h: fontSize * 1.1, align: 'center', baseline: 'bottom' },
      ]);
      if (placed) {
        ctx.textAlign = placed.align;
        ctx.textBaseline = placed.baseline;
        ctx.fillText(txt, placed.x, placed.y);
      }
    }

    const leftRimLon = (isPseudoCyl && isGlobalLon) ? (this.centerLon - 180 + 1e-4) : minLon;
    const startLat = Math.ceil(minLat / step) * step;
    for (let lat = startLat; lat <= maxLat + 1e-9; lat += step) {
      if (isPseudoCyl && Math.abs(lat) >= 89.99) continue;
      const pt = vpCache.fastProject(leftRimLon, lat);
      const txt = formatLatTick(lat);
      const w = measureLabelWidth(ctx, txt, fontSize);
      const yPos = clamp(pt.y, -hh + fontSize + 10, hh - fontSize - 10);
      const cands = [];
      if (isPseudoCyl && pt.x - 6 - w >= -hw + 8) {
        cands.push({ x: pt.x - 6, y: yPos, w, h: fontSize * 1.1, align: 'right', baseline: 'middle' });
      }
      cands.push({ x: Math.max(-hw + 10, pt.x + 8), y: yPos, w, h: fontSize * 1.1, align: 'left', baseline: 'middle' });
      const placed = labelPlacer.tryPlace(cands);
      if (placed) {
        ctx.textAlign = placed.align;
        ctx.textBaseline = placed.baseline;
        ctx.fillText(txt, placed.x, placed.y);
      }
    }

    ctx.restore();
  }

  draw(ctx, _t = 0) {
    if (this.width <= 0 || this.height <= 0) return;

    const hw = this.width * 0.5;
    const hh = this.height * 0.5;
    const drawProg = clamp(Number.isFinite(Number(this.drawProgress)) ? Number(this.drawProgress) : 1, 0, 1);
    const vpCache = this._getViewportCache();
    const { boundary, fastProject } = vpCache;
    const isOrtho = this.projection === 'orthographic';
    const isCurvedBoundary = boundary.kind === 'circle' || boundary.kind === 'polygon';
    const useNativePath2D = isRealCanvas2DCtx(ctx);
    const styleLookup = this._buildFeatureStyleLookup();
    const labelFontFamily = resolveFontFamily(this.fontFamily);

    ctx.save();
    const baseAlpha = ctx.globalAlpha;
    ctx.beginPath();
    ctx.rect(-hw, -hh, this.width, this.height);
    ctx.clip();

    // 1. Map viewport backdrop
    if (this.bgColor) {
      ctx.fillStyle = this.bgColor;
      ctx.fillRect(-hw, -hh, this.width, this.height);
    }

    // Resolve inset panels early so we can reserve their space in the label placer
    const resolvedInsets = this._resolveInsetRects();
    const labelPlacer = createLabelPlacer(-hw + 8, -hh + 8, hw - 8, hh - 8, 3);
    for (let i = 0; i < resolvedInsets.length; i++) {
      const { rx, ry, rw, rh } = resolvedInsets[i];
      labelPlacer.reserve(rx, ry, rx + rw, ry + rh);
    }

    // Pre-reserve visible marker dots & labels so city/polygon/graticule labels never collide with them
    for (let i = 0; i < this.markers.length; i++) {
      const marker = this.markers[i];
      const pt = fastProject(marker.lon, marker.lat);
      if (isOrtho && !pt.visible) continue;
      const mr = marker.highlight ? marker.radius + 4 : marker.radius;
      labelPlacer.reserve(pt.x - mr, pt.y - mr, pt.x + mr, pt.y + mr, 2);
      if (marker.label) {
        const mLabel = normalizeNfc(marker.label);
        ctx.save();
        ctx.font = `500 ${this.fontSize}px ${labelFontFamily}`;
        const mw = measureLabelWidth(ctx, mLabel, this.fontSize);
        ctx.restore();
        const mx = pt.x + marker.labelOffsetX;
        const my = pt.y + marker.labelOffsetY;
        const mh = this.fontSize * 1.15;
        labelPlacer.reserve(mx, my - mh * 0.5, mx + mw, my + mh * 0.5, 2);
      }
    }

    // 1b. Curved globe/map ocean fill & inner clip (orthographic / naturalEarth / equalEarth)
    ctx.save();
    if (isCurvedBoundary) {
      this._drawOceanDiscAndRim(ctx, boundary, baseAlpha, 'fill');
      this._traceBoundaryClip(ctx, boundary);
      ctx.clip();
    }

    // 2. Optional curved graticule grid
    if (this.graticule) {
      this._drawGraticule(ctx, vpCache, baseAlpha);
    }

    const layerSet = Array.isArray(this.layers) && this.layers.length > 0 ? new Set(this.layers) : null;
    const activeFeatures = layerSet
      ? this._features.filter((f) => layerSet.has((f.layer || '').toLowerCase()))
      : this._features;

    const pendingPolygonLabels = [];

    // 3. Landmass, river/line, and city/point features
    if (drawProg > 0.001 && activeFeatures.length > 0) {
      const drawPolygonFeature = (feat, minDotRadius = 0) => {
        const highlighted = this._isHighlightedFeature(feat);
        const style = this._resolveFeatureStyle(feat, styleLookup);
        const targetFill = style?.fill !== undefined ? style.fill : (highlighted ? this.highlightFill : this.landFill);
        const targetStroke = style?.stroke !== undefined ? style.stroke : (highlighted ? this.highlightStroke : this.landStroke);
        const targetStrokeWidth = style?.strokeWidth !== undefined && Number.isFinite(Number(style.strokeWidth))
          ? Math.max(0, Number(style.strokeWidth))
          : this.strokeWidth;
        const styleOpacity = style?.opacity !== undefined && Number.isFinite(Number(style.opacity))
          ? clamp(Number(style.opacity), 0, 1)
          : 1;

        if (feat.kind === 'geo' && drawProg >= 0.9999) {
          // Fast Polyline / native Path2D path with true 'evenodd' polygon holes
          const fast = this._compileFastGeoFeature(feat, 'polygon', vpCache);
          if (fast.polylines.length === 0) return;

          ctx.save();
          ctx.globalAlpha = baseAlpha * styleOpacity;
          if (useNativePath2D && fast.path2d) {
            if (targetFill) {
              ctx.fillStyle = targetFill;
              ctx.fill(fast.path2d, 'evenodd');
            }
            if (targetStroke && targetStrokeWidth > 0) {
              ctx.strokeStyle = targetStroke;
              ctx.lineWidth = targetStrokeWidth;
              ctx.lineCap = 'round';
              ctx.lineJoin = 'round';
              ctx.stroke(fast.path2d);
            }
          } else {
            tracePolylinesOnCtx(ctx, fast.polylines, true);
            if (targetFill) {
              ctx.fillStyle = targetFill;
              ctx.fill('evenodd');
            }
            if (targetStroke && targetStrokeWidth > 0) {
              ctx.strokeStyle = targetStroke;
              ctx.lineWidth = targetStrokeWidth;
              ctx.lineCap = 'round';
              ctx.lineJoin = 'round';
              ctx.stroke();
            }
          }
          ctx.restore();

          if (styleOpacity > 0.01 && (this.showFeatureLabels || (style && style.label)) && minDotRadius === 0) {
            const labelText = normalizeNfc(String(style?.label ?? (feat.nameVi || feat.name || '')));
            if (labelText) {
              const centroid = this._getFeatureVisualCentroid(feat, fast, vpCache);
              if (centroid) {
                pendingPolygonLabels.push({
                  feat,
                  labelText,
                  centroid,
                  highlighted,
                  styleOpacity,
                  priority: highlighted ? 0 : 1,
                });
              }
            }
          }
        } else {
          // SVG or animated drawProgress < 1 via VectorPath.subcurve
          const vp = this._compileFeaturePath(feat, feat.kind === 'svg' ? 'svg' : 'polygon', vpCache);
          if (vp.segments.length === 0) return;

          ctx.save();
          ctx.globalAlpha = baseAlpha * styleOpacity;
          if (drawProg >= 0.9999) {
            vp.fill = targetFill;
            vp.fillRule = 'evenodd';
            vp.fillOpacity = 1;
            vp.stroke = targetStroke;
            vp.strokeWidth = targetStrokeWidth;
            vp.drawProgress = 1;
            vp.draw(ctx);
          } else {
            const sub = vp.subcurve(0, drawProg);
            sub.stroke = targetStroke;
            sub.strokeWidth = targetStrokeWidth;
            sub.fill = null;
            sub.draw(ctx);
            const fillAlpha = clamp((drawProg - 0.5) * 2, 0, 1);
            if (fillAlpha > 0.01 && targetFill) {
              vp.fill = targetFill;
              vp.fillRule = 'evenodd';
              vp.fillOpacity = fillAlpha;
              vp.stroke = null;
              vp.drawProgress = 1;
              vp.draw(ctx);
            }
          }
          ctx.restore();
        }

        // Minimum-visibility dot at macro scale for small coastal islands
        if (minDotRadius > 0 && Array.isArray(feat.polygons)) {
          for (const poly of feat.polygons) {
            const outer = poly[0];
            if (!Array.isArray(outer) || outer.length === 0) continue;
            let minX = Infinity;
            let maxX = -Infinity;
            let minY = Infinity;
            let maxY = -Infinity;
            let sumX = 0;
            let sumY = 0;
            let visPts = 0;
            for (const gPt of outer) {
              const p = fastProject(gPt.lon, gPt.lat);
              if (isOrtho && !p.visible) continue;
              visPts++;
              if (p.x < minX) minX = p.x;
              if (p.x > maxX) maxX = p.x;
              if (p.y < minY) minY = p.y;
              if (p.y > maxY) maxY = p.y;
              sumX += p.x;
              sumY += p.y;
            }
            if (visPts > 0 && Math.max(maxX - minX, maxY - minY) < minDotRadius * 1.8 && targetStroke && styleOpacity > 0.001) {
              const cx = sumX / visPts;
              const cy = sumY / visPts;
              ctx.save();
              ctx.globalAlpha = baseAlpha * styleOpacity;
              ctx.fillStyle = targetStroke;
              ctx.beginPath();
              ctx.arc(cx, cy, minDotRadius, 0, Math.PI * 2);
              ctx.fill();
              ctx.restore();
            }
          }
        }
      };

      const isArchipelagoLayer = (f) => (f.layer || '').toLowerCase() === 'archipelago';
      const isIslandLayer = (f) => (f.layer || '').toLowerCase() === 'island';

      for (const feat of activeFeatures) {
        if ((!feat.polygons && feat.kind !== 'svg') || isArchipelagoLayer(feat) || isIslandLayer(feat)) continue;
        drawPolygonFeature(feat, 0);
      }

      // 3b. Coastal islands (layer: "island")
      for (const feat of activeFeatures) {
        if (!isIslandLayer(feat)) continue;
        const highlighted = this._isHighlightedFeature(feat);
        if (feat.polygons) {
          drawPolygonFeature(feat, highlighted ? 2.3 : 1.8);
        }
        if (feat.points) {
          const style = this._resolveFeatureStyle(feat, styleLookup);
          const styleOpacity = style?.opacity !== undefined && Number.isFinite(Number(style.opacity))
            ? clamp(Number(style.opacity), 0, 1)
            : 1;
          const dotColor = style?.fill !== undefined
            ? style.fill
            : (style?.stroke !== undefined ? style.stroke : (highlighted ? this.highlightStroke : this.landStroke));
          if (styleOpacity > 0.001 && dotColor) {
            const r = highlighted ? 2.4 : 1.9;
            ctx.save();
            ctx.globalAlpha = baseAlpha * styleOpacity;
            ctx.fillStyle = dotColor;
            for (const geoPt of feat.points) {
              const pt = fastProject(geoPt.lon, geoPt.lat);
              if (isOrtho && !pt.visible) continue;
              ctx.beginPath();
              ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
              ctx.fill();
            }
            ctx.restore();
          }
        }
      }

      // 3c. Archipelagos (layer: "archipelago" + embedded VNM archipelagos)
      const drawnArchipelagoFrames = new Set();
      const drawSovereigntyFrame = (archKey, bounds, highlighted, labelText) => {
        if ((!this.showArchipelagoBounds && !this.showArchipelagoLabels) || !bounds) return;
        const frameKey = archKey || `${bounds.minLon},${bounds.minLat},${bounds.maxLon},${bounds.maxLat}`;
        if (drawnArchipelagoFrames.has(frameKey)) return;
        drawnArchipelagoFrames.add(frameKey);

        const tl = fastProject(bounds.minLon, bounds.maxLat);
        const br = fastProject(bounds.maxLon, bounds.minLat);
        if (isOrtho && (!tl.visible || !br.visible)) return;
        const rx = Math.min(tl.x, br.x);
        const ry = Math.min(tl.y, br.y);
        const rw = Math.abs(br.x - tl.x);
        const rh = Math.abs(br.y - tl.y);
        if (rw < 2 && rh < 2) return;

        ctx.save();
        const clampedRx = Math.max(-hw + 4, rx);
        const clampedRy = Math.max(-hh + 4, ry);
        const clampedRight = Math.min(hw - 4, rx + rw);
        const clampedBottom = Math.min(hh - 4, ry + rh);
        const drawRw = Math.max(0, clampedRight - clampedRx);
        const drawRh = Math.max(0, clampedBottom - clampedRy);
        if (this.showArchipelagoBounds && drawRw >= 2 && drawRh >= 2) {
          ctx.strokeStyle = highlighted ? this.highlightStroke : (this.archipelagoStroke ?? this.landStroke);
          ctx.lineWidth = highlighted ? 1.2 : 0.9;
          ctx.globalAlpha = baseAlpha * (highlighted ? 0.72 : 0.45);
          ctx.setLineDash([4, 4]);
          ctx.strokeRect(clampedRx, clampedRy, drawRw, drawRh);
          ctx.setLineDash([]);
          labelPlacer.reserve(clampedRx, clampedRy, clampedRight, clampedBottom, 2);
        }
        if (this.showArchipelagoLabels && labelText && typeof ctx.fillText === 'function' && drawRw >= 16 && drawRh >= 2) {
          const labelSize = Math.max(11, Math.round(this.fontSize * 0.8));
          const normalizedLabel = normalizeNfc(labelText);
          ctx.globalAlpha = baseAlpha * (highlighted ? 0.95 : 0.78);
          ctx.font = `500 ${labelSize}px ${labelFontFamily}`;
          ctx.fillStyle = highlighted ? this.highlightStroke : this.labelColor;
          ctx.textAlign = 'center';
          const labelGap = Math.max(8, Math.round(labelSize * 0.7));
          const placeAbove = clampedBottom + labelGap + labelSize + 4 > hh;
          const labelY = placeAbove
            ? Math.max(-hh + labelSize + 6, clampedRy - labelGap)
            : clampedBottom + labelGap;
          const estWidth = measureLabelWidth(ctx, normalizedLabel, labelSize);
          const margin = Math.min(6, hw * 0.1);
          const halfLabelW = Math.max(0, Math.min(hw - margin, estWidth * 0.5 + margin));
          const minLabelX = -hw + halfLabelW;
          const maxLabelX = hw - halfLabelW;
          const labelX = minLabelX <= maxLabelX
            ? clamp(clampedRx + drawRw * 0.5, minLabelX, maxLabelX)
            : 0;
          ctx.textBaseline = placeAbove ? 'bottom' : 'top';
          ctx.fillText(normalizedLabel, labelX, labelY);
          labelPlacer.reserve(
            labelX - estWidth * 0.5,
            placeAbove ? labelY - labelSize : labelY,
            labelX + estWidth * 0.5,
            placeAbove ? labelY : labelY + labelSize,
          );
        }
        ctx.restore();
      };

      const drawArchipelagoClusterDots = (geoPts, highlighted) => {
        const dotColor = highlighted ? this.highlightStroke : (this.archipelagoStroke ?? this.landStroke);
        const r = highlighted
          ? Math.max(2.4, this.archipelagoDotRadius + 0.4)
          : this.archipelagoDotRadius;
        ctx.save();
        ctx.fillStyle = dotColor;
        for (const geoPt of geoPts) {
          const pt = fastProject(geoPt.lon, geoPt.lat);
          if (isOrtho && !pt.visible) continue;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
          ctx.fill();
          labelPlacer.reserve(pt.x - r, pt.y - r, pt.x + r, pt.y + r, 1);
        }
        ctx.restore();
      };

      for (const feat of activeFeatures) {
        if (!isArchipelagoLayer(feat)) continue;
        const highlighted = this._isHighlightedFeature(feat);
        const frameLabel = feat.archipelagoLabel
          || (feat.archipelago === 'hoang_sa' ? 'Quần đảo Hoàng Sa'
            : feat.archipelago === 'truong_sa' ? 'Quần đảo Trường Sa'
              : feat.nameVi || feat.name);
        drawSovereigntyFrame(feat.archipelago || feat.id, feat.sovereigntyBounds, highlighted, frameLabel);

        if (feat.points) {
          drawArchipelagoClusterDots(feat.points, highlighted);
        }
        if (feat.polygons) {
          const centroids = [];
          for (const poly of feat.polygons) {
            const outer = poly[0];
            if (!Array.isArray(outer) || outer.length === 0) continue;
            let sLon = 0;
            let sLat = 0;
            for (const p of outer) { sLon += p.lon; sLat += p.lat; }
            centroids.push({ lon: sLon / outer.length, lat: sLat / outer.length });
          }
          drawArchipelagoClusterDots(centroids, highlighted);
        }
      }

      // Embedded archipelagos (e.g. eurasia-silk-road.geojson)
      if (!layerSet || layerSet.has('archipelago')) {
        for (const feat of activeFeatures) {
          if (!Array.isArray(feat.archipelagos)) continue;
          const parentHighlighted = this._isHighlightedFeature(feat);
          for (const arch of feat.archipelagos) {
            const archHighlighted = parentHighlighted || this._isHighlightedFeature({
              id: arch.archipelago,
              code: arch.parentCode,
              parentCode: arch.parentCode,
              name: arch.name,
              nameVi: arch.nameVi,
              archipelago: arch.archipelago,
              layer: 'archipelago',
            });
            drawSovereigntyFrame(arch.archipelago, arch.sovereigntyBounds, archHighlighted, arch.nameVi || arch.name);
            drawArchipelagoClusterDots(arch.islands, archHighlighted);
          }
        }
      }

      // 3d. Open LineString / MultiLineString layers (rivers, borders)
      for (const feat of activeFeatures) {
        if (!feat.lines || isArchipelagoLayer(feat) || isIslandLayer(feat)) continue;
        const highlighted = this._isHighlightedFeature(feat);
        const style = this._resolveFeatureStyle(feat, styleLookup);
        const styleOpacity = style?.opacity !== undefined && Number.isFinite(Number(style.opacity))
          ? clamp(Number(style.opacity), 0, 1)
          : 1;
        const targetStroke = style?.stroke !== undefined ? style.stroke : (highlighted ? this.highlightStroke : this.riverStroke);
        const targetWidth = style?.strokeWidth !== undefined && Number.isFinite(Number(style.strokeWidth))
          ? Math.max(0, Number(style.strokeWidth))
          : this.riverWidth;
        if (!targetStroke || targetWidth <= 0 || styleOpacity <= 0.001) continue;

        if (drawProg >= 0.9999) {
          const fast = this._compileFastGeoFeature(feat, 'line', vpCache);
          if (fast.polylines.length === 0) continue;
          ctx.save();
          ctx.globalAlpha = baseAlpha * styleOpacity;
          ctx.strokeStyle = targetStroke;
          ctx.lineWidth = targetWidth;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          if (useNativePath2D && fast.path2d) {
            ctx.stroke(fast.path2d);
          } else {
            tracePolylinesOnCtx(ctx, fast.polylines, false);
            ctx.stroke();
          }
          ctx.restore();
        } else {
          const vp = this._compileFeaturePath(feat, 'line', vpCache);
          if (vp.segments.length === 0) continue;
          ctx.save();
          ctx.globalAlpha = baseAlpha * styleOpacity;
          const sub = vp.subcurve(0, drawProg);
          sub.stroke = targetStroke;
          sub.strokeWidth = targetWidth;
          sub.fill = null;
          sub.draw(ctx);
          ctx.restore();
        }
      }

      // 3e. Point / MultiPoint layers (cities, landmarks)
      const pendingCityLabels = [];
      for (const feat of activeFeatures) {
        if (!feat.points || isArchipelagoLayer(feat) || isIslandLayer(feat)) continue;
        const highlighted = this._isHighlightedFeature(feat);
        const style = this._resolveFeatureStyle(feat, styleLookup);
        const styleOpacity = style?.opacity !== undefined && Number.isFinite(Number(style.opacity))
          ? clamp(Number(style.opacity), 0, 1)
          : 1;
        if (styleOpacity <= 0.001) continue;
        const dotColor = style?.fill !== undefined
          ? style.fill
          : (style?.stroke !== undefined ? style.stroke : (highlighted ? this.highlightStroke : this.cityColor));
        const ringStroke = style?.stroke !== undefined ? style.stroke : this.highlightStroke;
        for (const geoPt of feat.points) {
          const pt = fastProject(geoPt.lon, geoPt.lat);
          if (isOrtho && !pt.visible) continue;
          if (highlighted && ringStroke) {
            ctx.save();
            ctx.globalAlpha = baseAlpha * styleOpacity;
            ctx.strokeStyle = ringStroke;
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, this.cityRadius + 3.5, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
          }
          if (dotColor) {
            ctx.save();
            ctx.globalAlpha = baseAlpha * styleOpacity;
            ctx.fillStyle = dotColor;
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, this.cityRadius, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          }
          const dotReserveR = this.cityRadius;
          labelPlacer.reserve(pt.x - dotReserveR, pt.y - dotReserveR, pt.x + dotReserveR, pt.y + dotReserveR, 0);

          if (styleOpacity > 0.01 && (this.showFeatureLabels || (style && style.label))) {
            const labelName = normalizeNfc(String(style?.label ?? (feat.name || '')));
            if (labelName) {
              pendingCityLabels.push({ pt, name: labelName, highlighted, styleOpacity });
            }
          }
        }
      }

      // 3f. Collision-free city & visual-centroid polygon labels
      if (typeof ctx.fillText === 'function' && (pendingCityLabels.length > 0 || pendingPolygonLabels.length > 0)) {
        // City labels first (crisp editorial anchor, highlighted cities prioritized)
        if (pendingCityLabels.length > 0) {
          pendingCityLabels.sort((a, b) => (b.highlighted ? 1 : 0) - (a.highlighted ? 1 : 0));
          const cityFontSize = Math.max(11, Math.round(this.fontSize * 0.85));
          const cityOff = Math.max(8, this.cityRadius + 4.5);
          ctx.save();
          ctx.font = `500 ${cityFontSize}px ${labelFontFamily}`;
          for (const item of pendingCityLabels) {
            const w = measureLabelWidth(ctx, item.name, cityFontSize);
            const h = cityFontSize * 1.15;
            const cands = [
              { x: item.pt.x + cityOff, y: item.pt.y - 4, w, h, align: 'left', baseline: 'middle' },
              { x: item.pt.x - cityOff, y: item.pt.y - 4, w, h, align: 'right', baseline: 'middle' },
              { x: item.pt.x, y: item.pt.y - cityOff, w, h, align: 'center', baseline: 'bottom' },
              { x: item.pt.x, y: item.pt.y + cityOff, w, h, align: 'center', baseline: 'top' },
              { x: item.pt.x + cityOff, y: item.pt.y - cityOff, w, h, align: 'left', baseline: 'bottom' },
              { x: item.pt.x - cityOff, y: item.pt.y + cityOff, w, h, align: 'right', baseline: 'top' },
            ];
            const chosen = this.enableLabelCollisionAvoidance ? labelPlacer.tryPlace(cands) : cands[0];
            if (!chosen) continue;
            ctx.textAlign = chosen.align;
            ctx.textBaseline = chosen.baseline;
            const itemAlpha = item.styleOpacity ?? 1;
            if (this.bgColor && typeof ctx.strokeText === 'function') {
              ctx.strokeStyle = this.bgColor;
              ctx.lineWidth = 3;
              ctx.lineJoin = 'round';
              ctx.globalAlpha = baseAlpha * 0.85 * itemAlpha;
              ctx.strokeText(item.name, chosen.x, chosen.y);
            }
            ctx.fillStyle = item.highlighted ? this.highlightStroke : PALETTE.inkPure;
            ctx.globalAlpha = baseAlpha * 0.95 * itemAlpha;
            ctx.fillText(item.name, chosen.x, chosen.y);
          }
          ctx.restore();
        }

        // Polygon visual-centroid labels (sorted by priority then interior clearance distance)
        if (pendingPolygonLabels.length > 0) {
          pendingPolygonLabels.sort((a, b) => (a.priority - b.priority) || (b.centroid.distance - a.centroid.distance));
          const polyFontSize = Math.max(11, Math.round(this.fontSize * 0.8));
          ctx.save();
          ctx.font = `500 ${polyFontSize}px ${labelFontFamily}`;
          for (const item of pendingPolygonLabels) {
            if (item.centroid.distance < 3 && !item.highlighted) continue;
            const w = measureLabelWidth(ctx, item.labelText, polyFontSize);
            const h = polyFontSize * 1.15;
            const cx = item.centroid.x;
            const cy = item.centroid.y;
            const cands = [
              { x: cx, y: cy, w, h, align: 'center', baseline: 'middle' },
              { x: cx, y: cy - h * 0.7, w, h, align: 'center', baseline: 'middle' },
              { x: cx, y: cy + h * 0.7, w, h, align: 'center', baseline: 'middle' },
            ];
            const chosen = this.enableLabelCollisionAvoidance ? labelPlacer.tryPlace(cands) : cands[0];
            if (!chosen) continue;
            ctx.textAlign = chosen.align;
            ctx.textBaseline = chosen.baseline;
            const itemAlpha = item.styleOpacity ?? 1;
            if (this.bgColor && typeof ctx.strokeText === 'function') {
              ctx.strokeStyle = this.bgColor;
              ctx.lineWidth = 2.8;
              ctx.lineJoin = 'round';
              ctx.globalAlpha = baseAlpha * 0.8 * itemAlpha;
              ctx.strokeText(item.labelText, chosen.x, chosen.y);
            }
            ctx.fillStyle = item.highlighted ? this.highlightStroke : this.labelColor;
            ctx.globalAlpha = baseAlpha * (item.highlighted ? 0.95 : 0.82) * itemAlpha;
            ctx.fillText(item.labelText, chosen.x, chosen.y);
          }
          ctx.restore();
        }
      }
    }

    // 4. Routes via VectorPath.subcurve(0, p) + glowing head dot
    for (let i = 0; i < this.routes.length; i++) {
      const route = this.routes[i];
      const compiled = this._compileRoutePath(route, i, vpCache);
      if (compiled.segments.length === 0) continue;

      const legacyVp = route._legacyVp ?? this._legacyRouteVps[i];
      const rawProg = route.drawProgress !== null && route.drawProgress !== undefined
        ? route.drawProgress
        : (legacyVp?._initialState ? legacyVp.drawProgress : (compiled._initialState ? compiled.drawProgress : this.routeProgress));
      const p = clamp(Number.isFinite(Number(rawProg)) ? Number(rawProg) : 1, 0, 1);
      if (p <= 0.001) continue;

      const activePath = p >= 0.9999 ? compiled : compiled.subcurve(0, p, { byArcLength: route.byArcLength });
      if (activePath.segments.length === 0) continue;

      activePath.stroke = route.color;
      activePath.strokeWidth = route.strokeWidth;
      activePath.lineDash = route.lineDash;
      activePath.draw(ctx);

      if (route.showHead && p < 0.9999) {
        const lastSeg = activePath.segments[activePath.segments.length - 1];
        const headPt = cubicPointAt(lastSeg, 1);
        ctx.save();
        ctx.shadowColor = route.color;
        ctx.shadowBlur = 10;
        ctx.fillStyle = route.color;
        ctx.beginPath();
        ctx.arc(headPt.x, headPt.y, Math.max(3, route.strokeWidth * 1.6), 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    // 5. City / landmark markers + NFC labels
    for (const marker of this.markers) {
      const pt = fastProject(marker.lon, marker.lat);
      if (isOrtho && !pt.visible) continue;
      if (marker.highlight) {
        ctx.save();
        ctx.strokeStyle = marker.ringColor ?? PALETTE.accentAmber;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, marker.radius + 4, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
      ctx.fillStyle = marker.color ?? PALETTE.inkPure;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, marker.radius, 0, Math.PI * 2);
      ctx.fill();

      if (marker.label && typeof ctx.fillText === 'function') {
        const label = normalizeNfc(marker.label);
        ctx.save();
        ctx.font = `500 ${this.fontSize}px ${labelFontFamily}`;
        ctx.fillStyle = this.labelColor;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, pt.x + marker.labelOffsetX, pt.y + marker.labelOffsetY);
        ctx.restore();
      }
    }

    ctx.restore(); // end curved boundary inner clip

    // 5b. Crisp curved boundary rim (orthographic horizon / naturalEarth / equalEarth)
    if (isCurvedBoundary) {
      this._drawOceanDiscAndRim(ctx, boundary, baseAlpha, 'rim');
    }

    // 5c. Opt-in cartographic chrome (scale bar, compass rose, graticule ticks)
    this._drawScaleBar(ctx, baseAlpha, labelPlacer, labelFontFamily);
    this._drawCompassRose(ctx, baseAlpha, labelPlacer, labelFontFamily);
    this._drawGraticuleLabels(ctx, vpCache, baseAlpha, labelPlacer);

    // 5d. Zoomed editorial inset panels (e.g. Hoàng Sa & Trường Sa)
    this._drawInsets(ctx, resolvedInsets, activeFeatures, baseAlpha, labelFontFamily, styleLookup);

    // 6. Outer viewport border
    if (this.borderWidth > 0 && this.borderColor) {
      ctx.strokeStyle = this.borderColor;
      ctx.lineWidth = this.borderWidth;
      ctx.strokeRect(-hw + 0.5, -hh + 0.5, Math.max(0, this.width - 1), Math.max(0, this.height - 1));
    }

    ctx.restore();
  }
}

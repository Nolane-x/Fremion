/**
 * Browser-Safe GeoMap2D Primitive (Wave 3 History & Documentary)
 * - Offline simplified GeoJSON (FeatureCollection/Feature/Polygon/MultiPolygon), JSON regions, and SVG maps
 * - Loudly rejects remote http(s)/ws(s)/ftp:// URLs (strict zero-network guarantee)
 * - Dual Node (process.getBuiltinModule) + Browser (fetch) + data: URL offline loader with RenderGate barrier
 * - Deterministic Equirectangular & pole-safe Mercator projections + inverse unproject
 * - Spherical SLERP great-circle waypoints (incl. coincident & antipodal guards) + antimeridian subpath splitting
 * - Catmull-Rom cubic Bezier route compilation via VectorPath.subcurve(0, routeProgress)
 * - TimelineRuler era pairing & ArchivalMedia vignette pairing + AudioEventGraph SFX cues
 */

import { Node } from '../core/node.js';
import { PALETTE, LAYOUT } from '../core/palette.js';
import { clamp, lerp, resolveEasing } from '../core/easing.js';
import { VectorPath, parseSvgPath, cubicPointAt } from './vector-path.js';
import { normalizeNfc, resolveFontFamily } from './text-node.js';
import { parseSvgDimensions } from './archival-media.js';
import { isTopoJson, decodeTopoJson } from './geo-topo.js';
import { resolveFoleyPreset } from '../audio/foley.js';

export const MAP_PROJECTIONS = Object.freeze(['equirectangular', 'mercator']);

const MERC_MAX_LAT = 85.05112878;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export const DEFAULT_GEO_BOUNDS = Object.freeze({
  minLon: -180,
  maxLon: 180,
  minLat: -70,
  maxLat: 80,
});

function normZero(v) {
  return Object.is(v, -0) || v === 0 ? 0 : v;
}

function isRemoteUrl(src) {
  if (typeof src !== 'string') return false;
  const s = src.trim();
  return /^(?:https?|wss?|ftp):\/\//i.test(s) || s.startsWith('//');
}

function validateBounds(rawBounds) {
  const b = rawBounds ?? DEFAULT_GEO_BOUNDS;
  if (!b || typeof b !== 'object') {
    throw new RangeError('GeoMap2D bounds must be an object { minLon, maxLon, minLat, maxLat }');
  }
  const minLon = Number(b.minLon);
  const maxLon = Number(b.maxLon);
  const minLat = Number(b.minLat);
  const maxLat = Number(b.maxLat);
  if (
    !Number.isFinite(minLon) || !Number.isFinite(maxLon)
    || !Number.isFinite(minLat) || !Number.isFinite(maxLat)
    || maxLon <= minLon || maxLat <= minLat
  ) {
    throw new RangeError(
      `GeoMap2D invalid bounds: minLon=${b.minLon}, maxLon=${b.maxLon}, minLat=${b.minLat}, maxLat=${b.maxLat}`,
    );
  }
  return { minLon, maxLon, minLat, maxLat };
}

function validateProjectionOpts(opts = {}) {
  const width = opts.width ?? 1120;
  const height = opts.height ?? 560;
  const projection = opts.projection ?? 'equirectangular';
  if (!Number.isFinite(width) || width <= 0) {
    throw new RangeError(`GeoMap2D width must be > 0, got ${width}`);
  }
  if (!Number.isFinite(height) || height <= 0) {
    throw new RangeError(`GeoMap2D height must be > 0, got ${height}`);
  }
  if (!MAP_PROJECTIONS.includes(projection)) {
    throw new RangeError(`GeoMap2D unknown projection "${String(projection)}"; expected one of ${MAP_PROJECTIONS.join(', ')}`);
  }
  const bounds = validateBounds(opts.bounds);
  return { width, height, projection, bounds };
}

function mercatorPsi(latDeg) {
  const phi = clamp(latDeg, -MERC_MAX_LAT, MERC_MAX_LAT) * DEG2RAD;
  return Math.log(Math.tan(Math.PI * 0.25 + phi * 0.5));
}

/**
 * Project geographic (lon, lat) degrees to local 2D viewport coordinates centered at (0, 0).
 */
export function projectGeoCoord(lon, lat, opts = {}) {
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) {
    throw new RangeError(`projectGeoCoord requires finite (lon, lat), got (${lon}, ${lat})`);
  }
  const { width, height, projection, bounds } = validateProjectionOpts(opts);
  const u = (lon - bounds.minLon) / (bounds.maxLon - bounds.minLon);
  let v;
  if (projection === 'mercator') {
    const psiMin = mercatorPsi(bounds.minLat);
    const psiMax = mercatorPsi(bounds.maxLat);
    const denom = psiMax - psiMin;
    v = Math.abs(denom) > 1e-12 ? (mercatorPsi(lat) - psiMin) / denom : 0.5;
  } else {
    v = (lat - bounds.minLat) / (bounds.maxLat - bounds.minLat);
  }
  return {
    x: normZero((u - 0.5) * width),
    y: normZero((0.5 - v) * height),
  };
}

/**
 * Inverse projection from local 2D viewport coordinates (px, py) back to { lon, lat } degrees.
 */
export function unprojectGeoCoord(px, py, opts = {}) {
  if (!Number.isFinite(px) || !Number.isFinite(py)) {
    throw new RangeError(`unprojectGeoCoord requires finite (px, py), got (${px}, ${py})`);
  }
  const { width, height, projection, bounds } = validateProjectionOpts(opts);
  const u = px / width + 0.5;
  const v = 0.5 - py / height;
  const lon = bounds.minLon + u * (bounds.maxLon - bounds.minLon);
  let lat;
  if (projection === 'mercator') {
    const psiMin = mercatorPsi(bounds.minLat);
    const psiMax = mercatorPsi(bounds.maxLat);
    const psi = lerp(psiMin, psiMax, v);
    lat = (2 * Math.atan(Math.exp(psi)) - Math.PI * 0.5) * RAD2DEG;
  } else {
    lat = bounds.minLat + v * (bounds.maxLat - bounds.minLat);
  }
  return {
    lon: normZero(lon),
    lat: normZero(lat),
  };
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
 * Split a sequence of { lon, lat } points at antimeridian jumps (|dlon| > 180)
 * so strokes never wrap horizontally across the entire map viewport.
 */
function splitAntimeridianPoints(points) {
  if (!Array.isArray(points) || points.length === 0) return [];
  const subpaths = [];
  let current = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    if (Math.abs(curr.lon - prev.lon) > 180) {
      if (current.length > 0) subpaths.push(current);
      current = [curr];
    } else {
      current.push(curr);
    }
  }
  if (current.length > 0) subpaths.push(current);
  return subpaths;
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

  // Simplified SVG path collection: { svgPaths: [ 'M ...' | { id?, name?, d, viewBox? } ] }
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

  // Simplified regional JSON: { regions: [{ id?, name?, code?, points | ring | rings | polygons }] }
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

export class GeoMap2D extends Node {
  constructor(opts = {}) {
    super({ idPrefix: 'geomap', ...opts });

    const validated = validateProjectionOpts(opts);
    this.width = validated.width;
    this.height = validated.height;
    this.projection = validated.projection;
    this.bounds = validated.bounds;

    const graticuleStep = opts.graticuleStep ?? 30;
    if (!Number.isFinite(graticuleStep) || graticuleStep <= 0) {
      throw new RangeError(`GeoMap2D graticuleStep must be > 0, got ${graticuleStep}`);
    }
    this.graticule = Boolean(opts.graticule ?? false);
    this.graticuleStep = graticuleStep;
    this.graticuleColor = opts.graticuleColor ?? PALETTE.inkFaint;

    this.bgColor = opts.bgColor !== undefined ? opts.bgColor : PALETTE.bgElevated;
    this.landFill = opts.landFill ?? PALETTE.bgSubtle;
    this.landStroke = opts.landStroke ?? PALETTE.inkDim;
    this.strokeWidth = Number.isFinite(Number(opts.strokeWidth)) ? Math.max(0, Number(opts.strokeWidth)) : 1.2;

    this.highlightRegions = Array.isArray(opts.highlightRegions)
      ? opts.highlightRegions.map((r) => normalizeNfc(String(r)))
      : [];
    this.highlightFill = opts.highlightFill ?? 'rgba(234, 179, 8, 0.16)';
    this.highlightStroke = opts.highlightStroke ?? PALETTE.accentAmber;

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
    this._featurePathsCache = new Map();
    this._routeCache = new Map();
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

  _initSourceLoad() {
    if (!this.src) {
      this._ready = true;
      return;
    }

    if (this.src.startsWith('data:')) {
      try {
        const raw = decodeDataUrlText(this.src);
        this._features = parseRawMapText(raw, 'data:', this.topoObject);
        this._featurePathsCache.clear();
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
            this._featurePathsCache.clear();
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
            this._featurePathsCache.clear();
            this._ready = true;
            if (this.autoFitBounds) {
              this.fitBounds(this.fitTarget, this.fitOptions);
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
          this._featurePathsCache.clear();
          this._ready = true;
          if (this.autoFitBounds) {
            this.fitBounds(this.fitTarget, this.fitOptions);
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
    return projectGeoCoord(lon, lat, {
      width: this.width,
      height: this.height,
      projection: this.projection,
      bounds: this.bounds,
    });
  }

  unproject(px, py) {
    return unprojectGeoCoord(px, py, {
      width: this.width,
      height: this.height,
      projection: this.projection,
      bounds: this.bounds,
    });
  }

  fitBounds(boundsOrFeatures = null, opts = {}) {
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
        this.bounds = { ...DEFAULT_GEO_BOUNDS };
        this._featurePathsCache.clear();
        this._routeCache.clear();
        for (let i = 0; i < this.routes.length; i++) {
          this._compileRoutePath(this.routes[i], i);
        }
        return this;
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

    this.bounds = {
      minLon: normZero(minLon),
      maxLon: normZero(maxLon),
      minLat: normZero(minLat),
      maxLat: normZero(maxLat),
    };
    this._featurePathsCache.clear();
    this._routeCache.clear();
    for (let i = 0; i < this.routes.length; i++) {
      this._compileRoutePath(this.routes[i], i);
    }
    return this;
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
    return this._compileRoutePath(spec, idx);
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

  /**
   * Snapshot-safe route drawing animation bound to Timeline + SFX cues.
   */
  animateRoute(timeline, routeIdOrIndex = 'all', opts = {}) {
    if (!timeline || typeof timeline.to !== 'function' || typeof timeline.action !== 'function') {
      throw new TypeError('GeoMap2D.animateRoute requires a valid Timeline instance');
    }
    const easeName = opts.ease ?? 'power3.inOut';
    resolveEasing(easeName); // validates easing loudly per Law 2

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
          advance: opts.advance,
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
          advance: opts.advance,
          label: opts.label ?? `geomap_route_${this.routes[idx].id}`,
        },
      );
    }

    if (endSfxRaw) {
      timeline.sfx(endSfxRaw, at + duration);
    }
    return timeline;
  }

  /**
   * Attach deterministic motion-coupled SFX cues onto Timeline / AudioEventGraph.
   */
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

  /**
   * Pair historical eras with a TimelineRuler (NFC uppercase chapters) and optional Timeline sync.
   */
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

  /**
   * Pair an ArchivalMedia documentary plate cleanly beside this GeoMap2D without overlap.
   */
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

    // Clamp inside safe editorial canvas area if requested (default true)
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

  _compileFeaturePath(feat, mode = null) {
    const resolvedMode = mode
      ?? (feat.kind === 'svg' ? 'svg'
        : feat.polygons ? 'polygon'
          : feat.lines ? 'line'
            : feat.points ? 'point'
              : 'polygon');
    const key = `${feat.id}|${resolvedMode}|${this.projection}|${this.width}x${this.height}|${this.bounds.minLon},${this.bounds.maxLon},${this.bounds.minLat},${this.bounds.maxLat}`;
    const cached = this._featurePathsCache.get(key);
    if (cached) return cached;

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
      for (const line of feat.lines) {
        const splitSubpaths = splitAntimeridianPoints(line);
        for (const sub of splitSubpaths) {
          if (sub.length < 2) continue;
          const projected = sub.map((pt) => this.project(pt.lon, pt.lat));
          subpathBreaks.push(segments.length);
          for (let i = 0; i < projected.length - 1; i++) {
            segments.push(lineSeg(projected[i], projected[i + 1]));
          }
          closedSubpaths.push(false);
        }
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
      this._featurePathsCache.set(key, vp);
      return vp;
    } else if (resolvedMode === 'polygon' && feat.polygons) {
      for (const polygon of feat.polygons) {
        for (const ring of polygon) {
          const splitSubpaths = splitAntimeridianPoints(ring);
          const isSingleRing = splitSubpaths.length === 1;
          for (const sub of splitSubpaths) {
            if (sub.length < 2) continue;
            const projected = sub.map((pt) => this.project(pt.lon, pt.lat));
            subpathBreaks.push(segments.length);
            for (let i = 0; i < projected.length - 1; i++) {
              segments.push(lineSeg(projected[i], projected[i + 1]));
            }
            const first = projected[0];
            const last = projected[projected.length - 1];
            const closed = isSingleRing && Math.hypot(last.x - first.x, last.y - first.y) <= 1e-4;
            if (isSingleRing && !closed && projected.length >= 3) {
              segments.push(lineSeg(last, first));
              closedSubpaths.push(true);
            } else {
              closedSubpaths.push(closed);
            }
          }
        }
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
      this._featurePathsCache.set(key, vp);
      return vp;
    }

    const vp = new VectorPath({
      segments,
      subpathBreaks,
      closedSubpaths,
      stroke: this.landStroke,
      fill: this.landFill,
      strokeWidth: this.strokeWidth,
      lineCap: 'round',
      lineJoin: 'round',
    });
    this._featurePathsCache.set(key, vp);
    return vp;
  }

  _compileRoutePath(routeSpec, idx) {
    const ptsKey = routeSpec.points.map((p) => `${p.lon},${p.lat}`).join(';');
    const key = `${idx}|${this.projection}|${this.width}x${this.height}|${this.bounds.minLon},${this.bounds.maxLon},${this.bounds.minLat},${this.bounds.maxLat}|${routeSpec.geodesic}|${routeSpec.segments}|${ptsKey}`;
    const cached = this._routeCache.get(key);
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

    const subpaths = splitAntimeridianPoints(waypoints);
    const segments = [];
    const subpathBreaks = [];
    const closedSubpaths = [];

    for (const sub of subpaths) {
      if (sub.length < 2) continue;
      const projected = sub.map((pt) => this.project(pt.lon, pt.lat));
      const cubics = catmullRomToCubicSegments(projected);
      if (cubics.length > 0) {
        subpathBreaks.push(segments.length);
        closedSubpaths.push(false);
        segments.push(...cubics);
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
    this._routeCache.set(key, vp);
    return vp;
  }

  _isHighlightedFeature(feat) {
    if (!Array.isArray(this.highlightRegions) || this.highlightRegions.length === 0) return false;
    const set = new Set(this.highlightRegions.map((s) => normalizeNfc(String(s)).toLowerCase()));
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

  getLocalBounds() {
    return {
      x: normZero(-this.width * 0.5),
      y: normZero(-this.height * 0.5),
      width: normZero(this.width),
      height: normZero(this.height),
    };
  }

  _drawGraticule(ctx) {
    const step = this.graticuleStep;
    const { minLon, maxLon, minLat, maxLat } = this.bounds;
    ctx.save();
    ctx.strokeStyle = this.graticuleColor;
    ctx.lineWidth = 0.75;
    ctx.beginPath();

    const startLon = Math.ceil(minLon / step) * step;
    for (let lon = startLon; lon <= maxLon + 1e-9; lon += step) {
      const p0 = this.project(lon, minLat);
      const p1 = this.project(lon, maxLat);
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
    }

    const startLat = Math.ceil(minLat / step) * step;
    for (let lat = startLat; lat <= maxLat + 1e-9; lat += step) {
      const p0 = this.project(minLon, lat);
      const p1 = this.project(maxLon, lat);
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
    }
    ctx.stroke();
    ctx.restore();
  }

  draw(ctx, _t = 0) {
    if (this.width <= 0 || this.height <= 0) return;

    const hw = this.width * 0.5;
    const hh = this.height * 0.5;
    const drawProg = clamp(Number.isFinite(Number(this.drawProgress)) ? Number(this.drawProgress) : 1, 0, 1);

    ctx.save();
    ctx.beginPath();
    ctx.rect(-hw, -hh, this.width, this.height);
    ctx.clip();

    // 1. Map viewport backdrop
    if (this.bgColor) {
      ctx.fillStyle = this.bgColor;
      ctx.fillRect(-hw, -hh, this.width, this.height);
    }

    // 2. Optional graticule grid
    if (this.graticule) {
      this._drawGraticule(ctx);
    }

    // 3. Landmass, river/line, and city/point features
    if (drawProg > 0.001 && this._features.length > 0) {
      const layerSet = Array.isArray(this.layers) && this.layers.length > 0 ? new Set(this.layers) : null;
      const activeFeatures = layerSet
        ? this._features.filter((f) => layerSet.has((f.layer || '').toLowerCase()))
        : this._features;

      // 3a. Polygon & SVG landmass features (excluding coastal islands & archipelagos drawn above)
      const drawPolygonFeature = (feat, minDotRadius = 0) => {
        const vp = this._compileFeaturePath(feat, feat.kind === 'svg' ? 'svg' : 'polygon');
        if (vp.segments.length === 0) return;
        const highlighted = this._isHighlightedFeature(feat);
        const targetFill = highlighted ? this.highlightFill : this.landFill;
        const targetStroke = highlighted ? this.highlightStroke : this.landStroke;

        if (drawProg >= 0.9999) {
          vp.fill = targetFill;
          vp.fillOpacity = 1;
          vp.stroke = targetStroke;
          vp.strokeWidth = this.strokeWidth;
          vp.drawProgress = 1;
          vp.draw(ctx);
        } else {
          const sub = vp.subcurve(0, drawProg);
          sub.stroke = targetStroke;
          sub.strokeWidth = this.strokeWidth;
          sub.fill = null;
          sub.draw(ctx);
          const fillAlpha = clamp((drawProg - 0.5) * 2, 0, 1);
          if (fillAlpha > 0.01 && targetFill) {
            vp.fill = targetFill;
            vp.fillOpacity = fillAlpha;
            vp.stroke = null;
            vp.drawProgress = 1;
            vp.draw(ctx);
          }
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
            for (const gPt of outer) {
              const p = this.project(gPt.lon, gPt.lat);
              if (p.x < minX) minX = p.x;
              if (p.x > maxX) maxX = p.x;
              if (p.y < minY) minY = p.y;
              if (p.y > maxY) maxY = p.y;
              sumX += p.x;
              sumY += p.y;
            }
            if (Math.max(maxX - minX, maxY - minY) < minDotRadius * 1.8) {
              const cx = sumX / outer.length;
              const cy = sumY / outer.length;
              ctx.save();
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

      // 3b. Coastal islands (layer: "island") — real polygon + macro-scale visibility guard
      for (const feat of activeFeatures) {
        if (!isIslandLayer(feat)) continue;
        const highlighted = this._isHighlightedFeature(feat);
        if (feat.polygons) {
          drawPolygonFeature(feat, highlighted ? 2.3 : 1.8);
        }
        if (feat.points) {
          const r = highlighted ? 2.4 : 1.9;
          ctx.save();
          ctx.fillStyle = highlighted ? this.highlightStroke : this.landStroke;
          for (const geoPt of feat.points) {
            const pt = this.project(geoPt.lon, geoPt.lat);
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        }
      }

      // 3c. Archipelagos (layer: "archipelago" + embedded VNM archipelagos)
      //     Renders real island cluster dots + subtle dashed sovereignty frame (NEVER solid fill!)
      const drawnArchipelagoFrames = new Set();
      const labelFontFamily = resolveFontFamily(this.fontFamily);
      const drawSovereigntyFrame = (archKey, bounds, highlighted, labelText) => {
        if ((!this.showArchipelagoBounds && !this.showArchipelagoLabels) || !bounds) return;
        const frameKey = archKey || `${bounds.minLon},${bounds.minLat},${bounds.maxLon},${bounds.maxLat}`;
        if (drawnArchipelagoFrames.has(frameKey)) return;
        drawnArchipelagoFrames.add(frameKey);

        const tl = this.project(bounds.minLon, bounds.maxLat);
        const br = this.project(bounds.maxLon, bounds.minLat);
        const rx = Math.min(tl.x, br.x);
        const ry = Math.min(tl.y, br.y);
        const rw = Math.abs(br.x - tl.x);
        const rh = Math.abs(br.y - tl.y);
        if (rw < 2 && rh < 2) return;

        ctx.save();
        const baseAlpha = ctx.globalAlpha;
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
          const measuredW = typeof ctx.measureText === 'function'
            ? Number(ctx.measureText(normalizedLabel)?.width)
            : NaN;
          const estWidth = Number.isFinite(measuredW) && measuredW > 0
            ? measuredW
            : normalizedLabel.length * labelSize * 0.56;
          const margin = Math.min(6, hw * 0.1);
          const halfLabelW = Math.max(0, Math.min(hw - margin, estWidth * 0.5 + margin));
          const minLabelX = -hw + halfLabelW;
          const maxLabelX = hw - halfLabelW;
          const labelX = minLabelX <= maxLabelX
            ? clamp(clampedRx + drawRw * 0.5, minLabelX, maxLabelX)
            : 0;
          ctx.textBaseline = placeAbove ? 'bottom' : 'top';
          ctx.fillText(normalizedLabel, labelX, labelY);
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
          const pt = this.project(geoPt.lon, geoPt.lat);
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
          ctx.fill();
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

      // Render embedded archipelagos (e.g. legacy 10-feature eurasia-silk-road.geojson) when not filtered out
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
        const vp = this._compileFeaturePath(feat, 'line');
        if (vp.segments.length === 0) continue;
        const highlighted = this._isHighlightedFeature(feat);
        const targetStroke = highlighted ? this.highlightStroke : this.riverStroke;

        if (drawProg >= 0.9999) {
          vp.fill = null;
          vp.stroke = targetStroke;
          vp.strokeWidth = this.riverWidth;
          vp.drawProgress = 1;
          vp.draw(ctx);
        } else {
          const sub = vp.subcurve(0, drawProg);
          sub.stroke = targetStroke;
          sub.strokeWidth = this.riverWidth;
          sub.fill = null;
          sub.draw(ctx);
        }
      }

      // 3e. Point / MultiPoint layers (cities, landmarks)
      for (const feat of activeFeatures) {
        if (!feat.points || isArchipelagoLayer(feat) || isIslandLayer(feat)) continue;
        const highlighted = this._isHighlightedFeature(feat);
        const dotColor = highlighted ? this.highlightStroke : this.cityColor;
        for (const geoPt of feat.points) {
          const pt = this.project(geoPt.lon, geoPt.lat);
          if (highlighted) {
            ctx.save();
            ctx.strokeStyle = this.highlightStroke;
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, this.cityRadius + 3.5, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
          }
          ctx.fillStyle = dotColor;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, this.cityRadius, 0, Math.PI * 2);
          ctx.fill();

          if (this.showFeatureLabels && feat.name && typeof ctx.fillText === 'function') {
            ctx.save();
            ctx.font = `500 ${this.fontSize}px ${labelFontFamily}`;
            ctx.fillStyle = this.labelColor;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillText(normalizeNfc(feat.name), pt.x + 8, pt.y - 8);
            ctx.restore();
          }
        }
      }
    }

    // 4. Routes via VectorPath.subcurve(0, p) + glowing head dot
    for (let i = 0; i < this.routes.length; i++) {
      const route = this.routes[i];
      const compiled = this._compileRoutePath(route, i);
      if (compiled.segments.length === 0) continue;

      const rawProg = route.drawProgress !== null && route.drawProgress !== undefined
        ? route.drawProgress
        : (compiled._initialState ? compiled.drawProgress : this.routeProgress);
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
    const markerFontFamily = resolveFontFamily(this.fontFamily);
    for (const marker of this.markers) {
      const pt = this.project(marker.lon, marker.lat);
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
        ctx.font = `500 ${this.fontSize}px ${markerFontFamily}`;
        ctx.fillStyle = this.labelColor;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, pt.x + marker.labelOffsetX, pt.y + marker.labelOffsetY);
        ctx.restore();
      }
    }

    // 6. Outer viewport border
    if (this.borderWidth > 0 && this.borderColor) {
      ctx.strokeStyle = this.borderColor;
      ctx.lineWidth = this.borderWidth;
      ctx.strokeRect(-hw + 0.5, -hh + 0.5, Math.max(0, this.width - 1), Math.max(0, this.height - 1));
    }

    ctx.restore();
  }
}

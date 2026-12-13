/**
 * Browser-Safe Cartographic Projections & Spherical Clipping Engine (Wave 7 Milestone 3 / ADR-028)
 *
 * Pure JS ESM — zero static `node:*` imports, strictly deterministic (zero randomness or wall-clock calls).
 * Canonical projections:
 * - `'equirectangular'` (Plate Carrée, backwards-compatible)
 * - `'mercator'` (Web/Spherical Mercator with ±85.05112878° pole clamping, backwards-compatible)
 * - `'naturalEarth'` (Tom Patterson Natural Earth I, Šavrič et al. 2011 polynomial + Newton-Raphson inverse)
 * - `'equalEarth'` (Šavrič et al. 2018 Equal Earth + Newton-Raphson inverse)
 * - `'orthographic'` (3D rotating spherical globe with `{ centerLon, centerLat, roll }` + exact horizon-limb clipping)
 */

import { clamp, lerp } from '../core/easing.js';

export const MAP_PROJECTIONS = Object.freeze([
  'equirectangular',
  'mercator',
  'naturalEarth',
  'equalEarth',
  'orthographic',
]);

export const DEFAULT_GEO_BOUNDS = Object.freeze({
  minLon: -180,
  maxLon: 180,
  minLat: -70,
  maxLat: 80,
});

export const MERC_MAX_LAT = 85.05112878;
export const EARTH_RADIUS_KM = 6371.0088;

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const HALF_PI = Math.PI * 0.5;
const TWO_PI = Math.PI * 2;

// Natural Earth I polynomial coefficients (Šavrič et al. 2011)
const NE_A0 = 0.8707;
const NE_A1 = -0.131979;
const NE_A2 = -0.013791;
const NE_A3 = 0.003971;
const NE_A4 = -0.001529;
const NE_B0 = 1.007226;
const NE_B1 = 0.015085;
const NE_B2 = -0.044475;
const NE_B3 = 0.028874;
const NE_B4 = -0.005916;
const NE_MAX_Y = (() => {
  const p = HALF_PI;
  const p2 = p * p;
  const p4 = p2 * p2;
  return p * (NE_B0 + p2 * (NE_B1 + p4 * (NE_B2 + p2 * (NE_B3 + p2 * NE_B4))));
})();

// Equal Earth coefficients (Šavrič et al. 2018)
const EE_A1 = 1.340264;
const EE_A2 = -0.081106;
const EE_A3 = 0.000893;
const EE_A4 = 0.003796;
const EE_M = Math.sqrt(3) * 0.5;
const EE_THETA_MAX = Math.asin(EE_M); // Math.PI / 3
const EE_MAX_Y = (() => {
  const t = EE_THETA_MAX;
  const t2 = t * t;
  const t6 = t2 * t2 * t2;
  return t * (EE_A1 + EE_A2 * t2 + t6 * (EE_A3 + EE_A4 * t2));
})();

const DEFAULT_GLOBE_SCALE = 0.94;

function normZero(v) {
  return Object.is(v, -0) || v === 0 ? 0 : v;
}

export function wrapLonDeg(lon) {
  let l = ((lon + 180) % 360 + 360) % 360 - 180;
  if (l === -180 && lon > 0) l = 180;
  return normZero(l);
}

function wrapAnglePi(a) {
  let x = a;
  while (x > Math.PI) x -= TWO_PI;
  while (x <= -Math.PI) x += TWO_PI;
  return x;
}

export function mercatorPsi(latDeg) {
  const phi = clamp(latDeg, -MERC_MAX_LAT, MERC_MAX_LAT) * DEG2RAD;
  return Math.log(Math.tan(Math.PI * 0.25 + phi * 0.5));
}

export function validateGeoBounds(rawBounds) {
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

export function validateProjectionName(projection) {
  if (typeof projection !== 'string' || !MAP_PROJECTIONS.includes(projection)) {
    throw new RangeError(
      `GeoMap2D unknown projection "${String(projection)}"; expected one of ${MAP_PROJECTIONS.join(', ')}`,
    );
  }
  return projection;
}

export function validateProjectionOpts(opts = {}) {
  const width = opts.width ?? 1120;
  const height = opts.height ?? 560;
  const projection = validateProjectionName(opts.projection ?? 'equirectangular');
  if (!Number.isFinite(width) || width <= 0) {
    throw new RangeError(`GeoMap2D width must be > 0, got ${width}`);
  }
  if (!Number.isFinite(height) || height <= 0) {
    throw new RangeError(`GeoMap2D height must be > 0, got ${height}`);
  }
  const bounds = validateGeoBounds(opts.bounds);
  const centerLon = opts.centerLon !== undefined && opts.centerLon !== null ? Number(opts.centerLon) : 0;
  const centerLat = opts.centerLat !== undefined && opts.centerLat !== null ? Number(opts.centerLat) : 0;
  const roll = opts.roll !== undefined && opts.roll !== null ? Number(opts.roll) : 0;
  const globeScale = opts.globeScale !== undefined && opts.globeScale !== null
    ? Number(opts.globeScale)
    : DEFAULT_GLOBE_SCALE;

  if (!Number.isFinite(centerLon)) {
    throw new RangeError(`GeoMap2D centerLon must be finite, got ${opts.centerLon}`);
  }
  if (!Number.isFinite(centerLat) || centerLat < -90 || centerLat > 90) {
    throw new RangeError(`GeoMap2D centerLat must be in [-90, 90], got ${opts.centerLat}`);
  }
  if (!Number.isFinite(roll)) {
    throw new RangeError(`GeoMap2D roll must be finite, got ${opts.roll}`);
  }
  if (!Number.isFinite(globeScale) || globeScale <= 0 || globeScale > 2) {
    throw new RangeError(`GeoMap2D globeScale must be in (0, 2], got ${opts.globeScale}`);
  }

  return { width, height, projection, bounds, centerLon, centerLat, roll, globeScale };
}

/**
 * Natural Earth I forward projection in canonical radian-plane units.
 */
export function naturalEarthForwardRaw(lonDeg, latDeg, centerLon = 0) {
  const phi = clamp(latDeg, -90, 90) * DEG2RAD;
  const dLon = centerLon === 0 ? lonDeg : wrapLonDeg(lonDeg - centerLon);
  const lam = dLon * DEG2RAD;
  const p2 = phi * phi;
  const p4 = p2 * p2;
  const p6 = p4 * p2;
  const l = NE_A0 + p2 * (NE_A1 + p2 * (NE_A2 + p6 * (NE_A3 + p2 * NE_A4)));
  const rx = lam * l;
  const ry = phi * (NE_B0 + p2 * (NE_B1 + p4 * (NE_B2 + p2 * (NE_B3 + p2 * NE_B4))));
  return { x: normZero(rx), y: normZero(ry) };
}

/**
 * Natural Earth I inverse projection via safeguarded Newton-Raphson (< 1e-10 accuracy).
 * Returns null if (rx, ry) lies outside the valid globe lobe.
 */
export function naturalEarthInverseRaw(rx, ry, centerLon = 0) {
  if (!Number.isFinite(rx) || !Number.isFinite(ry)) return null;
  if (Math.abs(ry) > NE_MAX_Y + 1e-6) return null;

  const targetY = clamp(ry, -NE_MAX_Y, NE_MAX_Y);
  let lo = -HALF_PI;
  let hi = HALF_PI;
  let phi = clamp(targetY / NE_B0, lo, hi);

  for (let iter = 0; iter < 16; iter++) {
    const p2 = phi * phi;
    const p4 = p2 * p2;
    const f = phi * (NE_B0 + p2 * (NE_B1 + p4 * (NE_B2 + p2 * (NE_B3 + p2 * NE_B4)))) - targetY;
    if (Math.abs(f) < 1e-12) break;
    if (f < 0) lo = Math.max(lo, phi);
    else hi = Math.min(hi, phi);

    const df = NE_B0 + p2 * (3 * NE_B1 + p4 * (7 * NE_B2 + p2 * (9 * NE_B3 + 11 * p2 * NE_B4)));
    let next = df > 1e-9 ? phi - f / df : (lo + hi) * 0.5;
    if (!Number.isFinite(next) || next < lo || next > hi) {
      next = (lo + hi) * 0.5;
    }
    const delta = Math.abs(next - phi);
    phi = next;
    if (delta < 1e-12) break;
  }

  const p2 = phi * phi;
  const p4 = p2 * p2;
  const p6 = p4 * p2;
  const l = NE_A0 + p2 * (NE_A1 + p2 * (NE_A2 + p6 * (NE_A3 + p2 * NE_A4)));
  const lam = rx / l;
  if (!Number.isFinite(lam) || Math.abs(lam) > Math.PI + 1e-5) return null;

  const lonDeg = centerLon === 0
    ? clamp(lam, -Math.PI, Math.PI) * RAD2DEG
    : wrapLonDeg(centerLon + clamp(lam, -Math.PI, Math.PI) * RAD2DEG);
  const latDeg = clamp(phi * RAD2DEG, -90, 90);
  return { lon: normZero(lonDeg), lat: normZero(latDeg) };
}

/**
 * Equal Earth forward projection (Šavrič et al. 2018) in canonical radian-plane units.
 */
export function equalEarthForwardRaw(lonDeg, latDeg, centerLon = 0) {
  const phi = clamp(latDeg, -90, 90) * DEG2RAD;
  const dLon = centerLon === 0 ? lonDeg : wrapLonDeg(lonDeg - centerLon);
  const lam = dLon * DEG2RAD;
  const theta = Math.asin(clamp(EE_M * Math.sin(phi), -1, 1));
  const t2 = theta * theta;
  const t6 = t2 * t2 * t2;
  const d = EE_A1 + 3 * EE_A2 * t2 + t6 * (7 * EE_A3 + 9 * EE_A4 * t2);
  const rx = (lam * Math.cos(theta)) / (EE_M * d);
  const ry = theta * (EE_A1 + EE_A2 * t2 + t6 * (EE_A3 + EE_A4 * t2));
  return { x: normZero(rx), y: normZero(ry) };
}

/**
 * Equal Earth inverse projection via safeguarded Newton-Raphson (< 1e-10 accuracy).
 * Returns null if (rx, ry) lies outside the valid globe lobe.
 */
export function equalEarthInverseRaw(rx, ry, centerLon = 0) {
  if (!Number.isFinite(rx) || !Number.isFinite(ry)) return null;
  if (Math.abs(ry) > EE_MAX_Y + 1e-6) return null;

  const targetY = clamp(ry, -EE_MAX_Y, EE_MAX_Y);
  let lo = -EE_THETA_MAX;
  let hi = EE_THETA_MAX;
  let theta = clamp(targetY / EE_A1, lo, hi);

  for (let iter = 0; iter < 16; iter++) {
    const t2 = theta * theta;
    const t6 = t2 * t2 * t2;
    const f = theta * (EE_A1 + EE_A2 * t2 + t6 * (EE_A3 + EE_A4 * t2)) - targetY;
    if (Math.abs(f) < 1e-12) break;
    if (f < 0) lo = Math.max(lo, theta);
    else hi = Math.min(hi, theta);

    const df = EE_A1 + 3 * EE_A2 * t2 + t6 * (7 * EE_A3 + 9 * EE_A4 * t2);
    let next = df > 1e-9 ? theta - f / df : (lo + hi) * 0.5;
    if (!Number.isFinite(next) || next < lo || next > hi) {
      next = (lo + hi) * 0.5;
    }
    const delta = Math.abs(next - theta);
    theta = next;
    if (delta < 1e-12) break;
  }

  const t2 = theta * theta;
  const t6 = t2 * t2 * t2;
  const d = EE_A1 + 3 * EE_A2 * t2 + t6 * (7 * EE_A3 + 9 * EE_A4 * t2);
  const cosTheta = Math.cos(theta);
  if (cosTheta <= 1e-12) return null;
  const lam = (rx * EE_M * d) / cosTheta;
  if (!Number.isFinite(lam) || Math.abs(lam) > Math.PI + 1e-5) return null;

  const sinPhi = clamp(Math.sin(theta) / EE_M, -1, 1);
  const latDeg = Math.asin(sinPhi) * RAD2DEG;
  const lonDeg = centerLon === 0
    ? clamp(lam, -Math.PI, Math.PI) * RAD2DEG
    : wrapLonDeg(centerLon + clamp(lam, -Math.PI, Math.PI) * RAD2DEG);
  return { lon: normZero(lonDeg), lat: normZero(latDeg) };
}

/**
 * Compute isotropic viewport transform for pseudocylindrical projections (`naturalEarth`, `equalEarth`).
 * For global longitude spans (`maxLon - minLon >= 360 - 1e-6`), evaluates canonical `dLon ∈ [-180, +180]`
 * centered at `centerLon` so arbitrary central meridians (`centerLon = 108`, `180`, etc.) never collapse.
 */
export function computePseudoCylTransform(projection, bounds, width, height, centerLon = 0) {
  const fwd = projection === 'equalEarth' ? equalEarthForwardRaw : naturalEarthForwardRaw;
  const latMid = clamp(0, bounds.minLat, bounds.maxLat);
  const sampleLats = [bounds.minLat, bounds.maxLat, latMid];
  const isGlobalLon = (bounds.maxLon - bounds.minLon) >= 360 - 1e-6;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  if (isGlobalLon) {
    // Canonical full-globe extent in relative longitude dLon ∈ [-180, +180] around centerLon
    for (const lat of sampleLats) {
      for (const dLon of [-180, 180]) {
        const p = fwd(dLon, lat, 0);
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
    }
  } else {
    const sampleLons = [bounds.minLon, bounds.maxLon, (bounds.minLon + bounds.maxLon) * 0.5];
    // Include seam edges if regional bounds cross centerLon ± 180°
    const k = Math.floor((bounds.minLon - (centerLon + 180)) / 360) + 1;
    const seam = centerLon + 180 + 360 * k;
    if (seam > bounds.minLon + 1e-6 && seam < bounds.maxLon - 1e-6) {
      sampleLons.push(seam - 1e-6, seam + 1e-6);
    }
    for (const lat of sampleLats) {
      for (const lon of sampleLons) {
        const p = fwd(lon, lat, centerLon);
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
    }
  }

  const spanX = Math.max(1e-9, maxX - minX);
  const spanY = Math.max(1e-9, maxY - minY);
  const scale = Math.min(width / spanX, height / spanY);
  const midX = (minX + maxX) * 0.5;
  const midY = (minY + maxY) * 0.5;
  return { scale, midX, midY, minX, maxX, minY, maxY };
}

/**
 * Project geographic (lon, lat) onto 3D camera-space unit sphere for Orthographic globe.
 * - `+x`: screen right, `+y`: screen up (geographic north when roll = 0), `+z`: toward viewer (`cosC`).
 */
export function orthographicUnitVec(lonDeg, latDeg, opts = {}) {
  const centerLon = Number(opts.centerLon ?? 0);
  const centerLat = Number(opts.centerLat ?? 0);
  const roll = Number(opts.roll ?? 0);

  const lam0 = centerLon * DEG2RAD;
  const phi0 = centerLat * DEG2RAD;
  const gamma = roll * DEG2RAD;
  const lam = lonDeg * DEG2RAD;
  const phi = clamp(latDeg, -90, 90) * DEG2RAD;
  const dLam = lam - lam0;

  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  const cosPhi0 = Math.cos(phi0);
  const sinPhi0 = Math.sin(phi0);
  const cosDLam = Math.cos(dLam);
  const sinDLam = Math.sin(dLam);

  const x0 = cosPhi * sinDLam;
  const y0 = cosPhi0 * sinPhi - sinPhi0 * cosPhi * cosDLam;
  const z = sinPhi0 * sinPhi + cosPhi0 * cosPhi * cosDLam;

  if (gamma === 0) {
    return { x: x0, y: y0, z };
  }
  const cosG = Math.cos(gamma);
  const sinG = Math.sin(gamma);
  return {
    x: x0 * cosG - y0 * sinG,
    y: x0 * sinG + y0 * cosG,
    z,
  };
}

export function getOrthographicRadius(opts = {}) {
  const width = opts.width ?? 1120;
  const height = opts.height ?? 560;
  const globeScale = opts.globeScale ?? DEFAULT_GLOBE_SCALE;
  return Math.min(width, height) * 0.5 * globeScale;
}

/**
 * Project geographic (lon, lat) degrees to local 2D viewport coordinates centered at (0, 0).
 * - Backwards-compatible `{ x, y }` for `equirectangular`, `mercator`, `naturalEarth`, `equalEarth`.
 * - Returns `{ x, y, visible, cosC }` for `orthographic` (`visible: cosC >= -1e-9`).
 */
export function projectGeoCoord(lon, lat, opts = {}) {
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) {
    throw new RangeError(`projectGeoCoord requires finite (lon, lat), got (${lon}, ${lat})`);
  }
  const { width, height, projection, bounds, centerLon, centerLat, roll, globeScale } = validateProjectionOpts(opts);

  if (projection === 'equirectangular') {
    const u = (lon - bounds.minLon) / (bounds.maxLon - bounds.minLon);
    const v = (lat - bounds.minLat) / (bounds.maxLat - bounds.minLat);
    return {
      x: normZero((u - 0.5) * width),
      y: normZero((0.5 - v) * height),
    };
  }

  if (projection === 'mercator') {
    const u = (lon - bounds.minLon) / (bounds.maxLon - bounds.minLon);
    const psiMin = mercatorPsi(bounds.minLat);
    const psiMax = mercatorPsi(bounds.maxLat);
    const denom = psiMax - psiMin;
    const v = Math.abs(denom) > 1e-12 ? (mercatorPsi(lat) - psiMin) / denom : 0.5;
    return {
      x: normZero((u - 0.5) * width),
      y: normZero((0.5 - v) * height),
    };
  }

  if (projection === 'naturalEarth' || projection === 'equalEarth') {
    const tf = computePseudoCylTransform(projection, bounds, width, height, centerLon);
    const fwd = projection === 'equalEarth' ? equalEarthForwardRaw : naturalEarthForwardRaw;
    const raw = fwd(lon, lat, centerLon);
    return {
      x: normZero((raw.x - tf.midX) * tf.scale),
      y: normZero(-(raw.y - tf.midY) * tf.scale),
    };
  }

  // Orthographic 3D globe
  const radius = Math.min(width, height) * 0.5 * globeScale;
  const v = orthographicUnitVec(lon, lat, { centerLon, centerLat, roll });
  return {
    x: normZero(v.x * radius),
    y: normZero(-v.y * radius),
    visible: v.z >= -1e-9,
    cosC: normZero(v.z),
  };
}

/**
 * Inverse projection from local 2D viewport coordinates (px, py) back to `{ lon, lat }` degrees.
 * Returns `null` if `(px, py)` falls outside the valid projection domain (e.g. outside the unit disc on `orthographic`).
 */
export function unprojectGeoCoord(px, py, opts = {}) {
  if (!Number.isFinite(px) || !Number.isFinite(py)) {
    throw new RangeError(`unprojectGeoCoord requires finite (px, py), got (${px}, ${py})`);
  }
  const { width, height, projection, bounds, centerLon, centerLat, roll, globeScale } = validateProjectionOpts(opts);

  if (projection === 'equirectangular') {
    const u = px / width + 0.5;
    const v = 0.5 - py / height;
    return {
      lon: normZero(bounds.minLon + u * (bounds.maxLon - bounds.minLon)),
      lat: normZero(bounds.minLat + v * (bounds.maxLat - bounds.minLat)),
    };
  }

  if (projection === 'mercator') {
    const u = px / width + 0.5;
    const v = 0.5 - py / height;
    const lon = bounds.minLon + u * (bounds.maxLon - bounds.minLon);
    const psiMin = mercatorPsi(bounds.minLat);
    const psiMax = mercatorPsi(bounds.maxLat);
    const psi = lerp(psiMin, psiMax, v);
    const lat = (2 * Math.atan(Math.exp(psi)) - HALF_PI) * RAD2DEG;
    return {
      lon: normZero(lon),
      lat: normZero(lat),
    };
  }

  if (projection === 'naturalEarth' || projection === 'equalEarth') {
    const tf = computePseudoCylTransform(projection, bounds, width, height, centerLon);
    const rx = tf.midX + px / tf.scale;
    const ry = tf.midY - py / tf.scale;
    const inv = projection === 'equalEarth' ? equalEarthInverseRaw : naturalEarthInverseRaw;
    return inv(rx, ry, centerLon);
  }

  // Orthographic inverse: strictly null outside the unit disc
  const radius = Math.min(width, height) * 0.5 * globeScale;
  const ux = px / radius;
  const uy = -py / radius;
  const rho2 = ux * ux + uy * uy;
  if (rho2 > 1 + 1e-9) return null;

  const gamma = roll * DEG2RAD;
  const cosG = Math.cos(gamma);
  const sinG = Math.sin(gamma);
  const x0 = ux * cosG + uy * sinG;
  const y0 = -ux * sinG + uy * cosG;

  const lam0 = centerLon * DEG2RAD;
  const phi0 = centerLat * DEG2RAD;
  const cosPhi0 = Math.cos(phi0);
  const sinPhi0 = Math.sin(phi0);
  const cosC = Math.sqrt(Math.max(0, 1 - rho2));

  const phi = Math.asin(clamp(cosC * sinPhi0 + y0 * cosPhi0, -1, 1));
  const lam = lam0 + Math.atan2(x0, cosPhi0 * cosC - y0 * sinPhi0);
  return {
    lon: normZero(wrapLonDeg(lam * RAD2DEG)),
    lat: normZero(clamp(phi * RAD2DEG, -90, 90)),
  };
}

function horizonIntersectUnit(a, b) {
  const denom = a.z - b.z;
  const t = Math.abs(denom) > 1e-12 ? clamp(a.z / denom, 0, 1) : 0.5;
  const ix = lerp(a.x, b.x, t);
  const iy = lerp(a.y, b.y, t);
  const len = Math.hypot(ix, iy);
  if (len <= 1e-12) return { x: 1, y: 0, z: 0 };
  return { x: ix / len, y: iy / len, z: 0 };
}

/**
 * Clip an open geographic polyline `Array<{lon, lat}>` against the Orthographic front hemisphere (`cosC >= 0`).
 * Returns an array of visible projected 2D polylines `Array<Array<{x, y}>>`.
 */
export function clipOrthographicPolyline(points, opts = {}) {
  if (!Array.isArray(points) || points.length < 2) return [];
  const radius = getOrthographicRadius(opts);
  const vecs = points.map((pt) => orthographicUnitVec(pt.lon, pt.lat, opts));
  const out = [];
  let current = null;

  const pushPt = (v) => {
    const p = { x: normZero(v.x * radius), y: normZero(-v.y * radius) };
    if (!current) current = [p];
    else {
      const prev = current[current.length - 1];
      if (Math.hypot(p.x - prev.x, p.y - prev.y) > 1e-6) current.push(p);
    }
  };
  const flush = () => {
    if (current && current.length >= 2) out.push(current);
    current = null;
  };

  if (vecs[0].z >= 0) pushPt(vecs[0]);

  for (let i = 1; i < vecs.length; i++) {
    const a = vecs[i - 1];
    const b = vecs[i];
    const aVis = a.z >= 0;
    const bVis = b.z >= 0;
    if (aVis && bVis) {
      pushPt(b);
    } else if (aVis && !bVis) {
      pushPt(horizonIntersectUnit(a, b));
      flush();
    } else if (!aVis && bVis) {
      flush();
      pushPt(horizonIntersectUnit(a, b));
      pushPt(b);
    }
  }
  flush();
  return out;
}

function normAngle2Pi(a) {
  return ((a % TWO_PI) + TWO_PI) % TWO_PI;
}

/**
 * Append unit-circle horizon limb arc points strictly CCW from `startAng` to `endAng`
 * (exclusive of endpoints, stepped every <= 3°).
 */
function appendCcwHorizonArc(dest, startAng, endAng, radius) {
  if (Math.abs(wrapAnglePi(endAng - startAng)) <= 1e-7) return;
  const dAng = normAngle2Pi(endAng - startAng);
  if (dAng <= 1e-7) return;
  const maxStepRad = 3 * DEG2RAD;
  const steps = Math.max(1, Math.ceil(dAng / maxStepRad));
  for (let s = 1; s < steps; s++) {
    const a = startAng + (dAng * s) / steps;
    const pt = {
      x: normZero(Math.cos(a) * radius),
      y: normZero(-Math.sin(a) * radius),
    };
    const prev = dest[dest.length - 1];
    if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) > 1e-6) {
      dest.push(pt);
    }
  }
}

/**
 * Build a full circular horizon disc ring (120 vertices) when a polygon encloses the entire front hemisphere.
 */
function buildFullHorizonDiscRing(radius, steps = 120) {
  const ring = new Array(steps);
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * TWO_PI;
    ring[i] = {
      x: normZero(Math.cos(a) * radius),
      y: normZero(-Math.sin(a) * radius),
    };
  }
  return ring;
}

/**
 * Compute exact Gauss-Bonnet spherical excesses of a closed unit-sphere polygon ring `vecs`
 * relative to the front center `P = (0, 0, +1)` and antipode `Q = (0, 0, -1)`.
 */
function computeSphericalExcesses(vecs) {
  const n = vecs.length;
  let sp = 0;
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const a = vecs[i];
    const b = vecs[(i + 1) % n];
    const det = a.x * b.y - a.y * b.x;
    const dot = a.x * b.x + a.y * b.y + a.z * b.z;
    sp += 2 * Math.atan2(det, 1 + a.z + b.z + dot);
    sq += 2 * Math.atan2(-det, 1 - a.z - b.z + dot);
  }
  return { sp, sq };
}

/**
 * Clip a closed geographic polygon ring `Array<{lon, lat}>` against the Orthographic front hemisphere (`cosC >= 0`).
 * - Normalizes true spherical winding orientation via Gauss-Bonnet spherical excess (works on both CW TopoJSON & CCW RFC 7946 rings).
 * - Extracts all front-hemisphere open arcs, sorts horizon crossings around the unit circle, and stitches disjoint visible lobes
 *   into separate closed rings along exact CCW horizon arcs (zero multi-crossing collapse, zero antipode invert-fill).
 * - When `visCount === 0`, performs a spherical point-in-polygon enclosure check against `(0, 0, +1)` and emits the full
 *   horizon disc ring if the polygon encloses the entire front hemisphere.
 * Returns `Array<Array<{x, y}>>` (0, 1, or multiple disjoint closed 2D rings).
 */
export function clipOrthographicRing(ring, opts = {}) {
  if (!Array.isArray(ring) || ring.length < 3) return [];
  const radius = getOrthographicRadius(opts);

  // Remove redundant duplicate closing vertex if present
  let n = ring.length;
  if (
    n > 3
    && Math.abs(ring[0].lon - ring[n - 1].lon) < 1e-9
    && Math.abs(ring[0].lat - ring[n - 1].lat) < 1e-9
  ) {
    n -= 1;
  }
  if (n < 3) return [];

  const vecs = new Array(n);
  let visCount = 0;
  for (let i = 0; i < n; i++) {
    const v = orthographicUnitVec(ring[i].lon, ring[i].lat, opts);
    vecs[i] = v;
    if (v.z >= 0) visCount++;
  }

  // Fast path: fully visible ring
  if (visCount === n) {
    const out = new Array(n);
    for (let i = 0; i < n; i++) {
      out[i] = { x: normZero(vecs[i].x * radius), y: normZero(-vecs[i].y * radius) };
    }
    return [out];
  }

  const { sp, sq } = computeSphericalExcesses(vecs);
  const winding = opts.winding ?? 'auto';

  // All vertices in back hemisphere: check if the polygon encloses the entire front hemisphere center (0, 0, +1)
  if (visCount === 0) {
    const diff = sp - sq;
    let enclosesFront = false;
    if (winding === 'ccw') {
      enclosesFront = diff > TWO_PI;
    } else if (winding === 'cw') {
      enclosesFront = diff < -TWO_PI;
    } else {
      // Auto mode handles mixed CW TopoJSON countries (area <= 0.41 sr around antipode)
      // and RFC 7946 CCW front-hemisphere-enclosing polygons (|sq| > 0.5 sr).
      enclosesFront = diff > TWO_PI && Math.abs(sq) > 0.5;
    }
    return enclosesFront ? [buildFullHorizonDiscRing(radius)] : [];
  }

  // Normalize ring orientation to CCW around its true interior (interior on left of directed edges)
  let workVecs = vecs;
  if (winding === 'cw') {
    workVecs = vecs.slice().reverse();
  } else if (winding !== 'ccw') {
    let smallArea = sp;
    while (smallArea > TWO_PI) smallArea -= 4 * Math.PI;
    while (smallArea <= -TWO_PI) smallArea += 4 * Math.PI;
    const isLargeCcwCap = sp > TWO_PI && Math.abs(sq) > 0.5;
    if (smallArea < 0 && !isLargeCcwCap) {
      workVecs = vecs.slice().reverse();
    }
  }

  // Find a back -> front transition so arc extraction starts cleanly at a horizon entry
  let startIdx = -1;
  for (let i = 0; i < n; i++) {
    const prev = workVecs[(i - 1 + n) % n];
    const curr = workVecs[i];
    if (prev.z < 0 && curr.z >= 0) {
      startIdx = i;
      break;
    }
  }
  if (startIdx === -1) return [];

  // Extract all maximal visible front-hemisphere open arcs (entry_k -> ... -> exit_k)
  const arcs = [];
  let currentPts = null;
  let currentEntry = null;
  let inFront = false;

  const startArc = (prev, curr) => {
    const entry = horizonIntersectUnit(prev, curr);
    currentEntry = entry;
    currentPts = [entry, curr];
    inFront = true;
  };
  const endArc = (prev, curr) => {
    const exit = horizonIntersectUnit(prev, curr);
    currentPts.push(exit);
    arcs.push({
      entry: currentEntry,
      exit,
      entryAng: normAngle2Pi(Math.atan2(currentEntry.y, currentEntry.x)),
      exitAng: normAngle2Pi(Math.atan2(exit.y, exit.x)),
      pts: currentPts,
    });
    currentPts = null;
    currentEntry = null;
    inFront = false;
  };

  startArc(workVecs[(startIdx - 1 + n) % n], workVecs[startIdx]);
  for (let step = 1; step < n; step++) {
    const prev = workVecs[(startIdx + step - 1) % n];
    const curr = workVecs[(startIdx + step) % n];
    const currVis = curr.z >= 0;
    if (inFront && currVis) {
      currentPts.push(curr);
    } else if (inFront && !currVis) {
      endArc(prev, curr);
    } else if (!inFront && currVis) {
      startArc(prev, curr);
    }
  }
  if (inFront) {
    endArc(workVecs[(startIdx + n - 1) % n], workVecs[(startIdx - 1 + n) % n]);
  }
  if (arcs.length === 0) return [];

  // Sort all 2m horizon crossings around the unit circle in CCW angular order
  const events = [];
  for (let k = 0; k < arcs.length; k++) {
    events.push({ type: 'exit', arcIdx: k, ang: arcs[k].exitAng });
    events.push({ type: 'entry', arcIdx: k, ang: arcs[k].entryAng });
  }
  events.sort((a, b) => {
    if (a.ang !== b.ang) return a.ang - b.ang;
    if (a.type !== b.type) return a.type === 'entry' ? -1 : 1;
    return a.arcIdx - b.arcIdx;
  });

  // Pair every exit event to its next CCW entry event along the horizon circle (1-to-1)
  const exitToNextArc = new Map();
  const usedEntries = new Set();
  const evLen = events.length;
  for (let i = 0; i < evLen; i++) {
    if (events[i].type !== 'exit') continue;
    for (let step = 1; step < evLen; step++) {
      const cand = events[(i + step) % evLen];
      if (cand.type === 'entry' && !usedEntries.has(cand.arcIdx)) {
        usedEntries.add(cand.arcIdx);
        exitToNextArc.set(events[i].arcIdx, cand.arcIdx);
        break;
      }
    }
  }

  // Trace closed cycles -> separate disjoint closed 2D rings
  const outputRings = [];
  const visitedArc = new Set();
  for (let k = 0; k < arcs.length; k++) {
    if (visitedArc.has(k)) continue;
    const ring2d = [];
    let cur = k;
    let guard = 0;
    while (!visitedArc.has(cur) && guard <= arcs.length) {
      guard++;
      visitedArc.add(cur);
      const arc = arcs[cur];
      for (let p = 0; p < arc.pts.length; p++) {
        const v = arc.pts[p];
        const pt = { x: normZero(v.x * radius), y: normZero(-v.y * radius) };
        const prev = ring2d[ring2d.length - 1];
        if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) > 1e-6) {
          ring2d.push(pt);
        }
      }
      const nextArc = exitToNextArc.get(cur);
      if (nextArc === undefined) break;
      appendCcwHorizonArc(ring2d, arc.exitAng, arcs[nextArc].entryAng, radius);
      cur = nextArc;
    }
    if (ring2d.length >= 3) {
      // Remove duplicate closing point if identical to ring2d[0]
      const first = ring2d[0];
      const last = ring2d[ring2d.length - 1];
      if (ring2d.length > 3 && Math.hypot(last.x - first.x, last.y - first.y) <= 1e-6) {
        ring2d.pop();
      }
      if (ring2d.length >= 3) outputRings.push(ring2d);
    }
  }

  return outputRings;
}

/**
 * Build the curved outer map boundary path/metadata for the active projection.
 * - `orthographic`: `{ kind: 'circle', cx: 0, cy: 0, radius }`
 * - `naturalEarth` / `equalEarth`: `{ kind: 'polygon', points: Array<{x, y}> }`
 * - `equirectangular` / `mercator`: `{ kind: 'rect', x, y, width, height }`
 */
export function buildProjectionBoundary(opts = {}) {
  const { width, height, projection, bounds, centerLon, centerLat, roll, globeScale } = validateProjectionOpts(opts);
  if (projection === 'orthographic') {
    return {
      kind: 'circle',
      cx: 0,
      cy: 0,
      radius: Math.min(width, height) * 0.5 * globeScale,
    };
  }
  if (projection === 'naturalEarth' || projection === 'equalEarth') {
    const stepDeg = 3;
    const pts = [];
    const projOpts = { width, height, projection, bounds, centerLon, centerLat, roll, globeScale };
    const isGlobalLon = (bounds.maxLon - bounds.minLon) >= 360 - 1e-6;
    const leftLon = isGlobalLon ? (centerLon - 180 + 1e-6) : bounds.minLon;
    const rightLon = isGlobalLon ? (centerLon + 180 - 1e-6) : bounds.maxLon;
    const latSteps = Math.max(2, Math.ceil((bounds.maxLat - bounds.minLat) / stepDeg));
    const lonSteps = Math.max(2, Math.ceil((rightLon - leftLon) / stepDeg));
    // Left meridian (bottom -> top)
    for (let i = 0; i <= latSteps; i++) {
      const lat = lerp(bounds.minLat, bounds.maxLat, i / latSteps);
      pts.push(projectGeoCoord(leftLon, lat, projOpts));
    }
    // Top parallel (left -> right)
    for (let i = 1; i <= lonSteps; i++) {
      const lon = lerp(leftLon, rightLon, i / lonSteps);
      pts.push(projectGeoCoord(lon, bounds.maxLat, projOpts));
    }
    // Right meridian (top -> bottom)
    for (let i = 1; i <= latSteps; i++) {
      const lat = lerp(bounds.maxLat, bounds.minLat, i / latSteps);
      pts.push(projectGeoCoord(rightLon, lat, projOpts));
    }
    // Bottom parallel (right -> left)
    for (let i = 1; i < lonSteps; i++) {
      const lon = lerp(rightLon, leftLon, i / lonSteps);
      pts.push(projectGeoCoord(lon, bounds.minLat, projOpts));
    }
    return { kind: 'polygon', points: pts };
  }
  return {
    kind: 'rect',
    x: normZero(-width * 0.5),
    y: normZero(-height * 0.5),
    width: normZero(width),
    height: normZero(height),
  };
}

/**
 * Deterministic spherical Haversine distance in kilometers between two `{ lon, lat }` or `[lon, lat]` points.
 */
export function haversineDistanceKm(p0, p1) {
  const read = (p) => {
    if (Array.isArray(p) && p.length >= 2) return { lon: Number(p[0]), lat: Number(p[1]) };
    if (p && typeof p === 'object') return { lon: Number(p.lon ?? p.lng ?? p.x), lat: Number(p.lat ?? p.y) };
    throw new RangeError(`haversineDistanceKm invalid point: ${JSON.stringify(p)}`);
  };
  const a = read(p0);
  const b = read(p1);
  if (!Number.isFinite(a.lon) || !Number.isFinite(a.lat) || !Number.isFinite(b.lon) || !Number.isFinite(b.lat)) {
    throw new RangeError('haversineDistanceKm requires finite coordinates');
  }
  const phi1 = a.lat * DEG2RAD;
  const phi2 = b.lat * DEG2RAD;
  const dPhi = (b.lat - a.lat) * DEG2RAD;
  const dLam = (b.lon - a.lon) * DEG2RAD;
  const s1 = Math.sin(dPhi * 0.5);
  const s2 = Math.sin(dLam * 0.5);
  const h = clamp(s1 * s1 + Math.cos(phi1) * Math.cos(phi2) * s2 * s2, 0, 1);
  return normZero(2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(h)));
}

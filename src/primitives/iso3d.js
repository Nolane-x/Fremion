/**
 * Lightweight 2.5D Orthographic / Isometric Canvas2D Projection Primitive
 * - Shapes: 'cube' | 'box' | 'cone' | 'cylinder' | 'pyramid' | 'prism' | 'plane' + custom vertices/faces
 * - Gimbal-safe R_z(roll) * R_x(pitch) * R_y(yaw) projection (no lookAt singularities at ±PI/2)
 * - Outward back-face culling + Painter's depth sort
 * - Rim shading (#FFFFFF lit / #52525B recessed) + #60A5FA cutting plane intersection
 * - Finite center-origin bounds even for 0x0x0 and pitch = ±PI/2
 */

import { Node } from '../core/node.js';
import { PALETTE } from '../core/palette.js';
import { clamp } from '../core/easing.js';
import { normalizeNfc, resolveFontFamily } from './text-node.js';

export const CONIC_PRESETS = Object.freeze(['circle', 'ellipse', 'parabola', 'hyperbola']);

const VALID_SHADING_MODES = new Set(['faceted', 'smooth', 'wireframe']);
const VALID_INTERSECTION_KINDS = new Set(['plane-sphere', 'plane-cylinder', 'plane-cone', 'plane-box', 'custom']);

function normZero(v) {
  return v === 0 ? 0 : v;
}

function parseVec3Strict(v, label = 'vector') {
  if (!v || typeof v !== 'object') {
    throw new TypeError(`Iso3D ${label} must be an {x, y, z} object or [x, y, z] array`);
  }
  let rx;
  let ry;
  let rz;
  if (Array.isArray(v)) {
    if (v.length < 3) {
      throw new TypeError(`Iso3D ${label} array must have at least 3 components`);
    }
    [rx, ry, rz] = v;
  } else {
    if (v.x === undefined || v.y === undefined || v.z === undefined) {
      throw new TypeError(`Iso3D ${label} object must define x, y, and z`);
    }
    rx = v.x;
    ry = v.y;
    rz = v.z;
  }
  if (typeof rx !== 'number' || typeof ry !== 'number' || typeof rz !== 'number') {
    throw new TypeError(`Iso3D ${label} components must be numbers`);
  }
  if (!Number.isFinite(rx) || !Number.isFinite(ry) || !Number.isFinite(rz)) {
    throw new RangeError(`Iso3D ${label} components must be finite numbers`);
  }
  return { x: normZero(rx), y: normZero(ry), z: normZero(rz) };
}

export function computeTorque(r, F) {
  const rv = parseVec3Strict(r, 'r');
  const fv = parseVec3Strict(F, 'F');
  const x = rv.y * fv.z - rv.z * fv.y;
  const y = rv.z * fv.x - rv.x * fv.z;
  const z = rv.x * fv.y - rv.y * fv.x;
  const magnitude = Math.hypot(x, y, z);
  return {
    x: normZero(x),
    y: normZero(y),
    z: normZero(z),
    magnitude: normZero(magnitude),
  };
}

function toNonNeg(val, fallback) {
  if (val === undefined || val === null) return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? Math.max(0, n) : fallback;
}

function toFinite(val, fallback) {
  if (val === undefined || val === null) return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function parseAlphaToken(tok) {
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)%?$/.test(tok)) return NaN;
  const val = tok.endsWith('%')
    ? parseFloat(tok.slice(0, -1)) / 100
    : parseFloat(tok);
  return Number.isFinite(val) ? clamp(val, 0, 1) : NaN;
}

function parseRgbChannelToken(tok) {
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)%?$/.test(tok)) return NaN;
  const val = tok.endsWith('%')
    ? parseFloat(tok.slice(0, -1)) * 2.55
    : parseFloat(tok);
  return Number.isFinite(val) ? Math.round(clamp(val, 0, 255)) : NaN;
}

function parseHexToRgba(color, alpha) {
  const safeAlpha = clamp(toFinite(alpha, 1), 0, 1);
  if (typeof color !== 'string') return `rgba(96, 165, 250, ${safeAlpha})`;
  const s = color.trim();
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
        return `rgba(${r}, ${g}, ${b}, ${safeAlpha})`;
      }
    } else if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
        return `rgba(${r}, ${g}, ${b}, ${safeAlpha})`;
      }
    }
  }
  const rgbMatch = /^rgba?\(\s*([^)]+)\s*\)$/i.exec(s);
  if (rgbMatch) {
    const body = rgbMatch[1].trim();
    let channels = null;
    let baseAlpha = 1;
    if (body.includes(',')) {
      const parts = body.split(',').map((p) => p.trim());
      if (parts.length === 3 || parts.length === 4) {
        channels = parts.slice(0, 3);
        if (parts.length === 4) {
          baseAlpha = parseAlphaToken(parts[3]);
          if (!Number.isFinite(baseAlpha)) channels = null;
        }
      }
    } else {
      const slashParts = body.split('/');
      if (slashParts.length === 1 || slashParts.length === 2) {
        const rgbTokens = slashParts[0].trim().split(/\s+/);
        if (rgbTokens.length === 3) {
          channels = rgbTokens;
          if (slashParts.length === 2) {
            baseAlpha = parseAlphaToken(slashParts[1].trim());
            if (!Number.isFinite(baseAlpha)) channels = null;
          }
        }
      }
    }
    if (channels) {
      const parsed = channels.map(parseRgbChannelToken);
      if (parsed.every((n) => Number.isFinite(n))) {
        const finalAlpha = normZero(Number(clamp(baseAlpha * safeAlpha, 0, 1).toFixed(6)));
        return `rgba(${parsed[0]}, ${parsed[1]}, ${parsed[2]}, ${finalAlpha})`;
      }
    }
  }
  return color;
}

function normalizeVec3(x, y, z) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    return { x: 0, y: 1, z: 0 };
  }
  const len = Math.hypot(x, y, z);
  if (!Number.isFinite(len) || len < 1e-12) return { x: 0, y: 1, z: 0 };
  return { x: normZero(x / len), y: normZero(y / len), z: normZero(z / len) };
}

function cross3(ax, ay, az, bx, by, bz) {
  return {
    x: ay * bz - az * by,
    y: az * bx - ax * bz,
    z: ax * by - ay * bx,
  };
}

function buildOrthonormalBasis(nxIn, nyIn, nzIn) {
  const n = normalizeVec3(nxIn, nyIn, nzIn);
  const candidates = Math.abs(n.y) < 0.9
    ? [{ x: 0, y: 1, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }]
    : [{ x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, { x: 0, y: 1, z: 0 }];
  let u = { x: 1, y: 0, z: 0 };
  for (const ref of candidates) {
    const uRaw = cross3(ref.x, ref.y, ref.z, n.x, n.y, n.z);
    if (Math.hypot(uRaw.x, uRaw.y, uRaw.z) >= 1e-12) {
      u = normalizeVec3(uRaw.x, uRaw.y, uRaw.z);
      break;
    }
  }
  const vRaw = cross3(n.x, n.y, n.z, u.x, u.y, u.z);
  const v = Math.hypot(vRaw.x, vRaw.y, vRaw.z) >= 1e-12
    ? normalizeVec3(vRaw.x, vRaw.y, vRaw.z)
    : { x: 0, y: 0, z: 1 };
  return { nx: n.x, ny: n.y, nz: n.z, u, v };
}

function buildBoxMesh(w, h, d) {
  const hw = w * 0.5;
  const hh = h * 0.5;
  const hd = d * 0.5;
  const vertices = [
    { x: -hw, y: -hh, z: hd },  // 0 front-bot-left
    { x: hw, y: -hh, z: hd },   // 1 front-bot-right
    { x: hw, y: hh, z: hd },    // 2 front-top-right
    { x: -hw, y: hh, z: hd },   // 3 front-top-left
    { x: -hw, y: -hh, z: -hd }, // 4 back-bot-left
    { x: hw, y: -hh, z: -hd },  // 5 back-bot-right
    { x: hw, y: hh, z: -hd },   // 6 back-top-right
    { x: -hw, y: hh, z: -hd },  // 7 back-top-left
  ];
  const faces = [
    [0, 1, 2, 3], // +z front
    [5, 4, 7, 6], // -z back
    [1, 5, 6, 2], // +x right
    [4, 0, 3, 7], // -x left
    [3, 2, 6, 7], // +y top
    [4, 5, 1, 0], // -y bottom
  ];
  return { vertices, faces, closed: true };
}

function buildPyramidMesh(w, h, d) {
  const hw = w * 0.5;
  const hh = h * 0.5;
  const hd = d * 0.5;
  const vertices = [
    { x: -hw, y: -hh, z: hd },  // 0 front-left
    { x: hw, y: -hh, z: hd },   // 1 front-right
    { x: hw, y: -hh, z: -hd },  // 2 back-right
    { x: -hw, y: -hh, z: -hd }, // 3 back-left
    { x: 0, y: hh, z: 0 },      // 4 apex
  ];
  const faces = [
    [3, 2, 1, 0], // -y base
    [0, 1, 4],    // +z front
    [1, 2, 4],    // +x right
    [2, 3, 4],    // -z back
    [3, 0, 4],    // -x left
  ];
  return { vertices, faces, closed: true };
}

function buildConeMesh(w, h, d, segments) {
  const n = Math.max(3, Math.round(segments));
  const hw = w * 0.5;
  const hh = h * 0.5;
  const hd = d * 0.5;
  const vertices = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    vertices.push({
      x: hw * Math.cos(a),
      y: -hh,
      z: -hd * Math.sin(a),
    });
  }
  const apexIdx = n;
  vertices.push({ x: 0, y: hh, z: 0 });

  const faces = [];
  const baseFace = [];
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    faces.push([i, next, apexIdx]);
    baseFace.push(n - 1 - i);
  }
  faces.push(baseFace);
  return { vertices, faces, closed: true };
}

function buildCylinderMesh(w, h, d, segments) {
  const n = Math.max(3, Math.round(segments));
  const hw = w * 0.5;
  const hh = h * 0.5;
  const hd = d * 0.5;
  const vertices = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const x = hw * Math.cos(a);
    const z = -hd * Math.sin(a);
    vertices.push({ x, y: -hh, z }); // bottom i
    vertices.push({ x, y: hh, z });  // top i
  }

  const faces = [];
  const topFace = [];
  const botFace = [];
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    const b0 = i * 2;
    const t0 = b0 + 1;
    const b1 = next * 2;
    const t1 = b1 + 1;
    faces.push([b0, b1, t1, t0]);
    topFace.push(t0);
    botFace.push((n - 1 - i) * 2);
  }
  faces.push(topFace);
  faces.push(botFace);
  return { vertices, faces, closed: true };
}

function buildPlaneMesh(w, d) {
  const hw = w * 0.5;
  const hd = d * 0.5;
  const vertices = [
    { x: -hw, y: 0, z: hd },
    { x: hw, y: 0, z: hd },
    { x: hw, y: 0, z: -hd },
    { x: -hw, y: 0, z: -hd },
  ];
  return {
    vertices,
    faces: [[0, 1, 2, 3]],
    closed: false,
  };
}

function buildDoubleConeMesh(w, h, d, segments) {
  const n = Math.max(3, Math.round(segments));
  const hw = w * 0.5;
  const hh = h * 0.5;
  const hd = d * 0.5;
  const vertices = [];

  // 0 .. n-1: upper ring (y = +hh)
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    vertices.push({
      x: hw * Math.cos(a),
      y: hh,
      z: -hd * Math.sin(a),
    });
  }

  // n .. 2n-1: lower ring (y = -hh)
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    vertices.push({
      x: hw * Math.cos(a),
      y: -hh,
      z: -hd * Math.sin(a),
    });
  }

  // 2n: shared apex at origin
  const apexIdx = 2 * n;
  vertices.push({ x: 0, y: 0, z: 0 });

  const faces = [];
  const topCap = [];
  const botCap = [];
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    // Upper nappe side (outward winding)
    faces.push([next, i, apexIdx]);
    // Lower nappe side (outward winding)
    faces.push([n + i, n + next, apexIdx]);
    topCap.push(i);
    botCap.push(2 * n - 1 - i);
  }
  faces.push(topCap);
  faces.push(botCap);
  return { vertices, faces, closed: true };
}

function buildSphereMesh(w, h, d, segments) {
  const nLon = Math.max(6, Math.round(segments));
  const nLat = Math.max(4, Math.round(segments * 0.5));
  const rx = w * 0.5;
  const ry = h * 0.5;
  const rz = d * 0.5;
  const vertices = [{ x: 0, y: ry, z: 0 }]; // 0: north pole

  for (let lat = 1; lat < nLat; lat++) {
    const phi = (lat / nLat) * Math.PI;
    const y = ry * Math.cos(phi);
    const sinPhi = Math.sin(phi);
    for (let lon = 0; lon < nLon; lon++) {
      const theta = (lon / nLon) * Math.PI * 2;
      vertices.push({
        x: normZero(rx * sinPhi * Math.cos(theta)),
        y: normZero(y),
        z: normZero(-rz * sinPhi * Math.sin(theta)),
      });
    }
  }

  const southIdx = vertices.length;
  vertices.push({ x: 0, y: -ry, z: 0 });

  const faces = [];
  // North pole cap
  for (let lon = 0; lon < nLon; lon++) {
    const next = (lon + 1) % nLon;
    faces.push([0, 1 + lon, 1 + next]);
  }
  // Mid bands
  for (let lat = 0; lat < nLat - 2; lat++) {
    const row0 = 1 + lat * nLon;
    const row1 = 1 + (lat + 1) * nLon;
    for (let lon = 0; lon < nLon; lon++) {
      const next = (lon + 1) % nLon;
      faces.push([row0 + lon, row1 + lon, row1 + next, row0 + next]);
    }
  }
  // South pole cap
  const lastRow = 1 + (nLat - 2) * nLon;
  for (let lon = 0; lon < nLon; lon++) {
    const next = (lon + 1) % nLon;
    faces.push([southIdx, lastRow + next, lastRow + lon]);
  }

  return { vertices, faces, closed: true };
}

function solveCosGe(ny, amp, thresh) {
  if (amp <= 1e-12) {
    return ny >= thresh - 1e-9 ? { uStart: 0, uEnd: Math.PI * 2, closed: true } : null;
  }
  const tau = (thresh - ny) / amp;
  if (tau <= -1 + 1e-9) {
    return { uStart: 0, uEnd: Math.PI * 2, closed: true };
  }
  if (tau >= 1 - 1e-9) {
    return null;
  }
  const alpha = Math.acos(clamp(tau, -1, 1));
  return { uStart: -alpha, uEnd: alpha, closed: false };
}

function solveCosLe(ny, amp, posThresh) {
  if (amp <= 1e-12) {
    return ny <= -posThresh + 1e-9 ? { uStart: 0, uEnd: Math.PI * 2, closed: true } : null;
  }
  const tau = (-posThresh - ny) / amp;
  if (tau >= 1 - 1e-9) {
    return { uStart: 0, uEnd: Math.PI * 2, closed: true };
  }
  if (tau <= -1 + 1e-9) {
    return null;
  }
  const alpha = Math.acos(clamp(tau, -1, 1));
  return { uStart: alpha, uEnd: Math.PI * 2 - alpha, closed: false };
}

function normalizeVectorSpec(spec, idx = 0) {
  if (!spec || typeof spec !== 'object') {
    throw new TypeError(`Iso3D vectors[${idx}] must be an object`);
  }
  const from = spec.from !== undefined && spec.from !== null
    ? parseVec3Strict(spec.from, `vectors[${idx}].from`)
    : { x: 0, y: 0, z: 0 };

  let to;
  if (spec.to !== undefined && spec.to !== null) {
    to = parseVec3Strict(spec.to, `vectors[${idx}].to`);
  } else if (spec.dir !== undefined && spec.dir !== null) {
    const dir = parseVec3Strict(spec.dir, `vectors[${idx}].dir`);
    to = {
      x: normZero(from.x + dir.x),
      y: normZero(from.y + dir.y),
      z: normZero(from.z + dir.z),
    };
  } else {
    throw new TypeError(`Iso3D vectors[${idx}] must define either "to" or "dir"`);
  }

  const headAngle = spec.headAngle !== undefined && spec.headAngle !== null
    ? Number(spec.headAngle)
    : Math.PI / 7;
  if (!Number.isFinite(headAngle)) {
    throw new RangeError(`Iso3D vectors[${idx}].headAngle must be finite`);
  }

  const color = spec.color ?? PALETTE.inkPure;
  return {
    id: spec.id != null ? String(spec.id) : `vec_${idx}`,
    from,
    to,
    color,
    strokeWidth: toNonNeg(spec.strokeWidth, 2.4),
    headSize: toNonNeg(spec.headSize, 12),
    headAngle,
    label: spec.label != null ? normalizeNfc(spec.label) : '',
    labelColor: spec.labelColor ?? color,
    showSpinArc: Boolean(spec.showSpinArc),
    spinArcRadius: toNonNeg(spec.spinArcRadius, 22),
  };
}

function normalizeTorqueSpec(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new TypeError('Iso3D torqueSpec must be a non-null object');
  }
  if (spec.r === undefined || spec.r === null || spec.F === undefined || spec.F === null) {
    throw new TypeError('Iso3D torqueSpec requires both r and F vectors');
  }
  const origin = spec.origin !== undefined && spec.origin !== null
    ? parseVec3Strict(spec.origin, 'torqueSpec.origin')
    : { x: 0, y: 0, z: 0 };
  const r = parseVec3Strict(spec.r, 'torqueSpec.r');
  const F = parseVec3Strict(spec.F, 'torqueSpec.F');
  const L = spec.L !== undefined && spec.L !== null
    ? parseVec3Strict(spec.L, 'torqueSpec.L')
    : null;

  let torqueScale = null;
  if (spec.torqueScale !== undefined && spec.torqueScale !== null) {
    if (typeof spec.torqueScale !== 'number' || !Number.isFinite(spec.torqueScale)) {
      throw new RangeError('Iso3D torqueSpec.torqueScale must be a finite number');
    }
    torqueScale = spec.torqueScale;
  }

  return {
    origin,
    r,
    F,
    L,
    torqueScale,
    rColor: spec.rColor ?? PALETTE.inkPure,
    fColor: spec.fColor ?? PALETTE.accentSlate,
    torqueColor: spec.torqueColor ?? PALETTE.accentAmber,
    lColor: spec.lColor ?? PALETTE.accentAmber,
    showSpinArc: spec.showSpinArc ?? true,
    spinArcRadius: toNonNeg(spec.spinArcRadius, 24),
    strokeWidth: toNonNeg(spec.strokeWidth, 2.6),
    headSize: toNonNeg(spec.headSize, 13),
    rLabel: normalizeNfc(spec.rLabel ?? 'r'),
    fLabel: normalizeNfc(spec.fLabel ?? 'F'),
    torqueLabel: normalizeNfc(spec.torqueLabel ?? 'τ = r × F'),
    lLabel: normalizeNfc(spec.lLabel ?? 'L'),
  };
}

function buildSpinArcPoints3D(vec) {
  const dx = vec.to.x - vec.from.x;
  const dy = vec.to.y - vec.from.y;
  const dz = vec.to.z - vec.from.z;
  const len3 = Math.hypot(dx, dy, dz);
  if (!Number.isFinite(len3) || len3 < 1e-9 || vec.spinArcRadius <= 0) return null;

  const { nx: ax, ny: ay, nz: az, u, v } = buildOrthonormalBasis(dx / len3, dy / len3, dz / len3);
  void ax; void ay; void az;

  const cx = vec.from.x + dx * 0.62;
  const cy = vec.from.y + dy * 0.62;
  const cz = vec.from.z + dz * 0.62;
  const R = vec.spinArcRadius;
  const segs = 24;
  const sweep = Math.PI * 1.55;
  const pts = [];
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * sweep;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    pts.push({
      x: cx + R * (ca * u.x + sa * v.x),
      y: cy + R * (ca * u.y + sa * v.y),
      z: cz + R * (ca * u.z + sa * v.z),
    });
  }
  return pts;
}

function normalizeSlicePlaneSpec(spec, idx, iso) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new TypeError(`Iso3D slicePlanes[${idx}] must be an object`);
  }
  const rawY = spec.sliceY ?? spec.sliceZ ?? spec.y;
  let sliceY = 0;
  if (rawY !== undefined && rawY !== null) {
    if (typeof rawY !== 'number' || !Number.isFinite(rawY)) {
      throw new RangeError(`Iso3D slicePlanes[${idx}].sliceY must be finite`);
    }
    sliceY = rawY;
  }

  const rawTilt = spec.sliceTilt ?? spec.tilt;
  let sliceTilt = 0;
  if (rawTilt !== undefined && rawTilt !== null) {
    if (typeof rawTilt !== 'number' || !Number.isFinite(rawTilt)) {
      throw new RangeError(`Iso3D slicePlanes[${idx}].sliceTilt must be finite`);
    }
    sliceTilt = rawTilt;
  }

  const rawAz = spec.sliceAzimuth ?? spec.azimuth;
  let sliceAzimuth = 0;
  if (rawAz !== undefined && rawAz !== null) {
    if (typeof rawAz !== 'number' || !Number.isFinite(rawAz)) {
      throw new RangeError(`Iso3D slicePlanes[${idx}].sliceAzimuth must be finite`);
    }
    sliceAzimuth = rawAz;
  }

  const rawNormal = spec.sliceNormal ?? spec.normal;
  let sliceNormal = null;
  if (rawNormal !== undefined && rawNormal !== null) {
    const n = parseVec3Strict(rawNormal, `slicePlanes[${idx}].normal`);
    const nLen = Math.hypot(n.x, n.y, n.z);
    if (nLen < 1e-12) {
      throw new RangeError(`Iso3D slicePlanes[${idx}].normal must have non-zero length`);
    }
    sliceNormal = {
      x: normZero(n.x / nLen),
      y: normZero(n.y / nLen),
      z: normZero(n.z / nLen),
    };
  }

  let samples = iso.sliceSamples;
  if (spec.samples !== undefined && spec.samples !== null) {
    if (typeof spec.samples !== 'number' || !Number.isFinite(spec.samples) || spec.samples < 8) {
      throw new RangeError(`Iso3D slicePlanes[${idx}].samples must be finite >= 8`);
    }
    samples = Math.round(spec.samples);
  }

  const rawPlaneSize = spec.planeSize ?? spec.slicePlaneSize;
  let planeSize = iso.slicePlaneSize;
  if (rawPlaneSize !== undefined && rawPlaneSize !== null) {
    if (typeof rawPlaneSize !== 'number' || !Number.isFinite(rawPlaneSize) || rawPlaneSize <= 0) {
      throw new RangeError(`Iso3D slicePlanes[${idx}].planeSize must be finite > 0`);
    }
    planeSize = rawPlaneSize;
  }

  const sliceColor = spec.sliceColor ?? spec.color ?? iso.sliceColor;
  const sliceFill = spec.sliceFill ?? spec.fill ?? parseHexToRgba(sliceColor, 0.22);
  const sliceCurveColor = spec.sliceCurveColor ?? spec.curveColor ?? sliceColor;
  const sliceCurveWidth = toNonNeg(spec.sliceCurveWidth ?? spec.curveWidth, iso.sliceCurveWidth);
  const sliceWidth = toNonNeg(spec.sliceWidth ?? spec.width, iso.sliceWidth);
  const showSlicePlane = Boolean(spec.showSlicePlane ?? spec.showPlane ?? true);

  return {
    id: spec.id != null ? normalizeNfc(String(spec.id)) : `slice_${idx}`,
    sliceY,
    sliceTilt,
    sliceAzimuth,
    sliceNormal,
    sliceColor,
    sliceFill,
    sliceCurveColor,
    sliceCurveWidth,
    sliceWidth,
    showSlicePlane,
    samples,
    planeSize,
    visible: spec.visible !== false,
  };
}

function normalizeIntersectionSpec(spec, idx, iso) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new TypeError(`Iso3D intersections[${idx}] must be an object`);
  }
  const kind = spec.kind;
  if (typeof kind !== 'string' || !VALID_INTERSECTION_KINDS.has(kind)) {
    throw new RangeError(`Unknown Iso3D intersection kind: ${String(kind)}`);
  }
  if (kind === 'custom' && typeof spec.sampleFn !== 'function') {
    throw new TypeError(`Iso3D intersections[${idx}] with kind "custom" requires a sampleFn(u)`);
  }

  let samples = 96;
  if (spec.samples !== undefined && spec.samples !== null) {
    if (typeof spec.samples !== 'number' || !Number.isFinite(spec.samples) || spec.samples < 8) {
      throw new RangeError(`Iso3D intersections[${idx}].samples must be finite >= 8`);
    }
    samples = Math.round(spec.samples);
  }

  let plane = { normal: { x: 0, y: 1, z: 0 }, d: 0 };
  if (spec.plane !== undefined && spec.plane !== null) {
    if (typeof spec.plane !== 'object' || Array.isArray(spec.plane)) {
      throw new TypeError(`Iso3D intersections[${idx}].plane must be an object`);
    }
    let normal = { x: 0, y: 1, z: 0 };
    if (spec.plane.normal !== undefined && spec.plane.normal !== null) {
      const n = parseVec3Strict(spec.plane.normal, `intersections[${idx}].plane.normal`);
      const nLen = Math.hypot(n.x, n.y, n.z);
      if (nLen < 1e-12) {
        throw new RangeError(`Iso3D intersections[${idx}].plane.normal must have non-zero length`);
      }
      normal = {
        x: normZero(n.x / nLen),
        y: normZero(n.y / nLen),
        z: normZero(n.z / nLen),
      };
    }
    let d = 0;
    if (spec.plane.d !== undefined && spec.plane.d !== null) {
      if (typeof spec.plane.d !== 'number' || !Number.isFinite(spec.plane.d)) {
        throw new RangeError(`Iso3D intersections[${idx}].plane.d must be finite`);
      }
      d = spec.plane.d;
    }
    plane = { normal, d };
  }

  const defaultClosed = kind === 'plane-sphere' || kind === 'plane-box';
  const color = spec.color ?? iso.sliceCurveColor;
  const hiddenColor = spec.hiddenColor ?? color;
  const hiddenOpacity = spec.hiddenOpacity !== undefined && spec.hiddenOpacity !== null
    ? clamp(toFinite(spec.hiddenOpacity, 0.28), 0, 1)
    : 0.28;
  const hiddenDash = Array.isArray(spec.hiddenDash)
    ? spec.hiddenDash.map((n) => Math.max(0.5, toFinite(n, 4)))
    : [4, 4];

  return {
    id: spec.id != null ? normalizeNfc(String(spec.id)) : `ix_${idx}`,
    kind,
    plane,
    samples,
    closed: spec.closed !== undefined ? Boolean(spec.closed) : defaultClosed,
    color,
    hiddenColor,
    hiddenOpacity,
    hiddenDash,
    strokeWidth: toNonNeg(spec.strokeWidth, iso.sliceCurveWidth),
    depthOcclude: spec.depthOcclude !== false,
    visible: spec.visible !== false,
  };
}

function estimateLabelBox(label, fontSize) {
  if (!label) return { width: 0, height: 0 };
  return {
    width: Math.max(fontSize * 0.65, label.length * fontSize * 0.58),
    height: fontSize * 1.25,
  };
}

export class Iso3D extends Node {
  constructor(opts = {}) {
    super({ idPrefix: 'iso3d', ...opts });

    const hasSize = opts.size !== undefined && opts.size !== null;
    const baseSize = toNonNeg(opts.size, 160);
    this.width = toNonNeg(opts.width, baseSize);
    this.height = toNonNeg(opts.height, baseSize);
    if (opts.depth !== undefined && opts.depth !== null) {
      this.depth = toNonNeg(opts.depth, baseSize);
    } else if (!hasSize && (opts.width !== undefined || opts.height !== undefined)) {
      if (this.width === 0 && this.height === 0) {
        this.depth = 0;
      } else {
        const minSide = Math.min(this.width, this.height);
        this.depth = minSide > 0 ? minSide * 0.6 : baseSize;
      }
    } else {
      this.depth = baseSize;
    }

    const rawShape = String(opts.shape ?? 'cube').toLowerCase();
    this.shape = rawShape === 'double-cone' ? 'doublecone' : rawShape;
    this.segments = Math.max(3, Math.round(toFinite(opts.segments, 24)));

    // Gimbal-safe Euler angles (radians)
    this.yaw = toFinite(opts.yaw, Math.PI / 4);
    this.pitch = toFinite(opts.pitch, 0.6154797086703873);
    this.roll = toFinite(opts.roll, 0);
    this.perspective = Math.max(0, toFinite(opts.perspective ?? opts.fov, 0));

    // Visual styling (Median-Lab monochrome obsidian + optional #60A5FA slice)
    this.stroke = opts.stroke ?? opts.strokeColor ?? PALETTE.inkPure;
    this.rimColor = opts.rimColor ?? PALETTE.inkDim;
    this.fill = opts.fill ?? null;
    this.strokeWidth = toNonNeg(opts.strokeWidth, 1.75);
    this.backfaceCull = opts.backfaceCull ?? true;

    const hasExplicitConic = opts.conicPreset !== undefined && opts.conicPreset !== null;
    const hasExplicitNormal = opts.sliceNormal !== undefined && opts.sliceNormal !== null;
    const hasExplicitSlice = Boolean(
      opts.showSlice
      || opts.sliceColor !== undefined
      || opts.accentColor !== undefined
      || opts.sliceY !== undefined
      || opts.sliceZ !== undefined
      || hasExplicitConic
      || hasExplicitNormal
    );
    this.showSlice = opts.showSlice ?? hasExplicitSlice;
    this.sliceColor = opts.sliceColor ?? opts.accentColor ?? PALETTE.accentSlate;
    this.sliceFill = opts.sliceFill ?? parseHexToRgba(this.sliceColor, 0.22);
    this.sliceWidth = toNonNeg(opts.sliceWidth, 2.2);
    this.sliceY = toFinite(opts.sliceY ?? opts.sliceZ, 0);
    this.sliceTilt = toFinite(opts.sliceTilt, 0);

    // Wave 2 conic section options
    if (opts.sliceAzimuth !== undefined && opts.sliceAzimuth !== null) {
      if (typeof opts.sliceAzimuth !== 'number' || !Number.isFinite(opts.sliceAzimuth)) {
        throw new RangeError('Iso3D sliceAzimuth must be a finite number');
      }
      this.sliceAzimuth = opts.sliceAzimuth;
    } else {
      this.sliceAzimuth = 0;
    }

    if (hasExplicitNormal) {
      const n = parseVec3Strict(opts.sliceNormal, 'sliceNormal');
      const nLen = Math.hypot(n.x, n.y, n.z);
      if (nLen < 1e-12) {
        throw new RangeError('Iso3D sliceNormal must have non-zero length');
      }
      this.sliceNormal = {
        x: normZero(n.x / nLen),
        y: normZero(n.y / nLen),
        z: normZero(n.z / nLen),
      };
    } else {
      this.sliceNormal = null;
    }

    this.sliceCurveColor = opts.sliceCurveColor ?? this.sliceColor;
    this.sliceCurveWidth = toNonNeg(opts.sliceCurveWidth, 2.6);

    if (opts.sliceSamples !== undefined && opts.sliceSamples !== null) {
      if (typeof opts.sliceSamples !== 'number' || !Number.isFinite(opts.sliceSamples) || opts.sliceSamples < 16) {
        throw new RangeError('Iso3D sliceSamples must be a finite number >= 16');
      }
      this.sliceSamples = Math.round(opts.sliceSamples);
    } else {
      this.sliceSamples = 96;
    }

    this.showSlicePlane = Boolean(opts.showSlicePlane ?? this.showSlice);

    if (opts.slicePlaneSize !== undefined && opts.slicePlaneSize !== null) {
      if (typeof opts.slicePlaneSize !== 'number' || !Number.isFinite(opts.slicePlaneSize) || opts.slicePlaneSize <= 0) {
        throw new RangeError('Iso3D slicePlaneSize must be a finite number > 0');
      }
      this.slicePlaneSize = opts.slicePlaneSize;
    } else {
      this.slicePlaneSize = null;
    }

    this.conicPreset = null;

    // Wave 2 2.5D vectors & torque/angular momentum options
    if (opts.vectors !== undefined) {
      if (!Array.isArray(opts.vectors)) {
        throw new TypeError('Iso3D vectors must be an array');
      }
      this.vectors = opts.vectors.map((v, idx) => normalizeVectorSpec(v, idx));
    } else {
      this.vectors = [];
    }

    this.torqueSpec = opts.torqueSpec !== undefined && opts.torqueSpec !== null
      ? normalizeTorqueSpec(opts.torqueSpec)
      : null;

    this.fontFamily = resolveFontFamily(opts.fontFamily ?? 'sans');
    if (opts.fontSize !== undefined && opts.fontSize !== null) {
      if (typeof opts.fontSize !== 'number' || !Number.isFinite(opts.fontSize) || opts.fontSize < 0) {
        throw new RangeError('Iso3D fontSize must be a finite non-negative number');
      }
      this.fontSize = opts.fontSize;
    } else {
      this.fontSize = 18;
    }

    // Optional custom mesh
    this.vertices = Array.isArray(opts.vertices)
      ? opts.vertices.map((v) => ({
        x: toFinite(v.x ?? v[0], 0),
        y: toFinite(v.y ?? v[1], 0),
        z: toFinite(v.z ?? v[2], 0),
      }))
      : null;
    this.faces = Array.isArray(opts.faces)
      ? opts.faces.map((f) => (Array.isArray(f) ? f.slice() : []))
      : null;
    this.closed = opts.closed ?? true;

    // W5-M3 Track 3B: Smooth camera-space shading, multi-plane slicePlanes, & analytic intersections
    const shadingMode = opts.shadingMode ?? 'faceted';
    if (typeof shadingMode !== 'string' || !VALID_SHADING_MODES.has(shadingMode)) {
      throw new RangeError(`Unknown Iso3D shadingMode: ${String(shadingMode)}`);
    }
    this.shadingMode = shadingMode;

    if (opts.specularIntensity !== undefined && opts.specularIntensity !== null) {
      if (typeof opts.specularIntensity !== 'number' || !Number.isFinite(opts.specularIntensity)) {
        throw new RangeError(`Iso3D specularIntensity must be a finite number, got ${opts.specularIntensity}`);
      }
      this.specularIntensity = clamp(opts.specularIntensity, 0, 0.25);
    } else {
      this.specularIntensity = 0.14;
    }

    if (opts.slicePlanes !== undefined && opts.slicePlanes !== null) {
      if (!Array.isArray(opts.slicePlanes)) {
        throw new TypeError('Iso3D slicePlanes must be an array');
      }
      this.slicePlanes = opts.slicePlanes.map((sp, idx) => normalizeSlicePlaneSpec(sp, idx, this));
    } else {
      this.slicePlanes = [];
    }

    this._intersectionSampleFns = new Map();
    this._initialIntersectionSampleFns = null;
    if (opts.intersections !== undefined && opts.intersections !== null) {
      if (!Array.isArray(opts.intersections)) {
        throw new TypeError('Iso3D intersections must be an array');
      }
      this.intersections = opts.intersections.map((ix, idx) => {
        const norm = normalizeIntersectionSpec(ix, idx, this);
        if (norm.kind === 'custom' && typeof ix.sampleFn === 'function') {
          this._intersectionSampleFns.set(`${norm.id}#${idx}`, ix.sampleFn);
          if (!this._intersectionSampleFns.has(norm.id)) {
            this._intersectionSampleFns.set(norm.id, ix.sampleFn);
          }
          this._intersectionSampleFns.set(idx, ix.sampleFn);
        }
        return norm;
      });
    } else {
      this.intersections = [];
    }

    if (hasExplicitConic) {
      this.setConicPreset(opts.conicPreset, {
        sliceAzimuth: opts.sliceAzimuth,
        sliceY: opts.sliceY ?? opts.sliceZ,
        sliceTilt: opts.sliceTilt,
        showSlicePlane: opts.showSlicePlane,
        sliceNormal: opts.sliceNormal,
      });
      if (opts.showSlice === false) {
        this.showSlice = false;
        if (opts.showSlicePlane === undefined) {
          this.showSlicePlane = false;
        }
      }
    }
  }

  captureInitialState() {
    if (!this._intersectionSampleFns) {
      this._intersectionSampleFns = new Map();
    }
    if (Array.isArray(this.intersections)) {
      for (let idx = 0; idx < this.intersections.length; idx++) {
        const ix = this.intersections[idx];
        if (ix && ix.kind === 'custom' && typeof ix.sampleFn === 'function') {
          if (ix.id != null) {
            this._intersectionSampleFns.set(`${ix.id}#${idx}`, ix.sampleFn);
            if (!this._intersectionSampleFns.has(ix.id)) {
              this._intersectionSampleFns.set(ix.id, ix.sampleFn);
            }
          }
          this._intersectionSampleFns.set(idx, ix.sampleFn);
        }
      }
    }
    this._initialIntersectionSampleFns = new Map(this._intersectionSampleFns);
    return super.captureInitialState();
  }

  resetToInitialState() {
    if (this._initialState && this._initialIntersectionSampleFns) {
      this._intersectionSampleFns = new Map(this._initialIntersectionSampleFns);
    }
    super.resetToInitialState();
  }

  _rotatePoint(x, y, z) {
    const yaw = toFinite(this.yaw, 0);
    const pitch = toFinite(this.pitch, 0);
    const roll = toFinite(this.roll, 0);
    const vx = toFinite(x, 0);
    const vy = toFinite(y, 0);
    const vz = toFinite(z, 0);

    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const cr = Math.cos(roll);
    const sr = Math.sin(roll);

    // R_y(yaw)
    const x1 = vx * cy + vz * sy;
    const y1 = vy;
    const z1 = -vx * sy + vz * cy;

    // R_x(pitch)
    const x2 = x1;
    const y2 = y1 * cp - z1 * sp;
    const z2 = y1 * sp + z1 * cp;

    // R_z(roll)
    const rx = x2 * cr - y2 * sr;
    const ry = x2 * sr + y2 * cr;
    const rz = z2;

    return { rx: normZero(rx), ry: normZero(ry), rz: normZero(rz) };
  }

  project(x, y, z) {
    const { rx, ry, rz } = this._rotatePoint(
      toFinite(x, 0),
      toFinite(y, 0),
      toFinite(z, 0),
    );
    const persp = toFinite(this.perspective, 0);
    if (persp > 0) {
      const denom = Math.max(1e-3, persp - rz);
      const scale = persp / denom;
      return {
        x: normZero(rx * scale),
        y: normZero(-ry * scale),
        z: normZero(rz),
      };
    }
    return {
      x: normZero(rx),
      y: normZero(-ry),
      z: normZero(rz),
    };
  }

  _getMesh() {
    if (this.vertices && this.faces) {
      return {
        vertices: this.vertices,
        faces: this.faces,
        closed: Boolean(this.closed),
      };
    }

    const w = toNonNeg(this.width, 0);
    const h = toNonNeg(this.height, 0);
    const d = toNonNeg(this.depth, 0);
    if (w <= 0 && h <= 0 && d <= 0) {
      return { vertices: [], faces: [], closed: true };
    }

    switch (this.shape) {
      case 'cone':
        return buildConeMesh(w, h, d, this.segments);
      case 'doublecone':
      case 'double-cone':
        return buildDoubleConeMesh(w, h, d, this.segments);
      case 'cylinder':
        return buildCylinderMesh(w, h, d, this.segments);
      case 'sphere':
        return buildSphereMesh(w, h, d, this.segments);
      case 'prism':
        return buildCylinderMesh(w, h, d, 3);
      case 'pyramid':
        return buildPyramidMesh(w, h, d);
      case 'plane':
        return buildPlaneMesh(w, d > 0 ? d : h);
      case 'cube':
      case 'box':
      default:
        return buildBoxMesh(w, h, d);
    }
  }

  setConicPreset(preset, opts = {}) {
    if (typeof preset !== 'string') {
      throw new RangeError(`Unknown Iso3D conicPreset: ${String(preset)}`);
    }
    const normalized = preset.toLowerCase();
    if (!CONIC_PRESETS.includes(normalized)) {
      throw new RangeError(`Unknown Iso3D conicPreset: ${preset}`);
    }

    if (opts.sliceAzimuth !== undefined && opts.sliceAzimuth !== null) {
      if (typeof opts.sliceAzimuth !== 'number' || !Number.isFinite(opts.sliceAzimuth)) {
        throw new RangeError('Iso3D sliceAzimuth must be a finite number');
      }
      this.sliceAzimuth = opts.sliceAzimuth;
    }

    const isDouble = this.shape === 'doublecone' || this.shape === 'double-cone';
    const hSafe = this.height > 0 ? this.height : 1;
    const kx = isDouble ? this.width / hSafe : this.width / (2 * hSafe);
    const kz = isDouble ? this.depth / hSafe : this.depth / (2 * hSafe);
    const az = this.sliceAzimuth;
    const kDir = Math.hypot(kx * Math.sin(az), kz * Math.cos(az));
    const thetaCrit = Math.atan2(1, kDir);

    let canonicalTilt = 0;
    let canonicalY = 0;
    switch (normalized) {
      case 'circle':
        canonicalTilt = 0;
        canonicalY = this.height * 0.24;
        break;
      case 'ellipse':
        canonicalTilt = 0.48 * thetaCrit;
        canonicalY = this.height * 0.24;
        break;
      case 'parabola':
        canonicalTilt = thetaCrit;
        canonicalY = this.height * 0.16;
        break;
      case 'hyperbola':
        canonicalTilt = Math.min(
          Math.PI * 0.495,
          Math.max(thetaCrit * 1.45, (thetaCrit + Math.PI * 0.5) * 0.5),
        );
        canonicalY = this.height * 0.16;
        break;
    }

    if (opts.sliceTilt !== undefined && opts.sliceTilt !== null) {
      this.sliceTilt = toFinite(opts.sliceTilt, canonicalTilt);
    } else {
      this.sliceTilt = canonicalTilt;
    }

    if (opts.sliceY !== undefined && opts.sliceY !== null) {
      this.sliceY = toFinite(opts.sliceY, canonicalY);
    } else {
      this.sliceY = canonicalY;
    }

    if (opts.sliceNormal !== undefined && opts.sliceNormal !== null) {
      const n = parseVec3Strict(opts.sliceNormal, 'sliceNormal');
      const nLen = Math.hypot(n.x, n.y, n.z);
      if (nLen < 1e-12) {
        throw new RangeError('Iso3D sliceNormal must have non-zero length');
      }
      this.sliceNormal = {
        x: normZero(n.x / nLen),
        y: normZero(n.y / nLen),
        z: normZero(n.z / nLen),
      };
    } else {
      this.sliceNormal = null;
    }

    this.conicPreset = normalized;
    this.showSlice = true;
    this.showSlicePlane = opts.showSlicePlane !== undefined ? Boolean(opts.showSlicePlane) : true;
    return this;
  }

  _getCuttingPlaneBasisFor(spec = this) {
    let nx;
    let ny;
    let nz;
    if (spec.sliceNormal !== null && spec.sliceNormal !== undefined) {
      const n = parseVec3Strict(spec.sliceNormal, 'sliceNormal');
      const nLen = Math.hypot(n.x, n.y, n.z);
      if (nLen < 1e-12) {
        throw new RangeError('Iso3D sliceNormal must have non-zero length');
      }
      nx = n.x / nLen;
      ny = n.y / nLen;
      nz = n.z / nLen;
    } else {
      const tilt = toFinite(spec.sliceTilt, 0);
      const az = toFinite(spec.sliceAzimuth, 0);
      nx = -Math.sin(tilt) * Math.sin(az);
      ny = Math.cos(tilt);
      nz = Math.sin(tilt) * Math.cos(az);
    }
    const totalPlaneD = toFinite(spec.sliceY, 0) * ny;
    const basis = buildOrthonormalBasis(nx, ny, nz);
    return { nx: basis.nx, ny: basis.ny, nz: basis.nz, totalPlaneD, u: basis.u, v: basis.v };
  }

  _getCuttingPlaneBasis() {
    return this._getCuttingPlaneBasisFor(this);
  }

  _computeConicForPlane(basis, samples, planeSizeOverride = null) {
    const isDouble = this.shape === 'doublecone' || this.shape === 'double-cone';
    const H = this.height;
    const W = this.width;
    const D = this.depth;
    if (W <= 0 || H <= 0 || D <= 0) return null;

    const { nx, ny, nz, totalPlaneD, u, v } = basis;
    const span = planeSizeOverride !== null && planeSizeOverride !== undefined
      ? planeSizeOverride
      : (this.slicePlaneSize !== null && this.slicePlaneSize !== undefined
        ? this.slicePlaneSize
        : Math.max(W, D) * 1.15);
    const pc = { x: nx * totalPlaneD, y: ny * totalPlaneD, z: nz * totalPlaneD };
    const planeCorners = [
      { x: normZero(pc.x - span * u.x - span * v.x), y: normZero(pc.y - span * u.y - span * v.y), z: normZero(pc.z - span * u.z - span * v.z) },
      { x: normZero(pc.x + span * u.x - span * v.x), y: normZero(pc.y + span * u.y - span * v.y), z: normZero(pc.z + span * u.z - span * v.z) },
      { x: normZero(pc.x + span * u.x + span * v.x), y: normZero(pc.y + span * u.y + span * v.y), z: normZero(pc.z + span * u.z + span * v.z) },
      { x: normZero(pc.x - span * u.x + span * v.x), y: normZero(pc.y - span * u.y + span * v.y), z: normZero(pc.z - span * u.z + span * v.z) },
    ];

    const yApex = isDouble ? 0 : H * 0.5;
    const yMin = isDouble ? -H * 0.5 : -H;
    const yMax = isDouble ? H * 0.5 : 0;
    const kx = isDouble ? W / H : W / (2 * H);
    const kz = isDouble ? D / H : D / (2 * H);
    if (kx <= 1e-12 || kz <= 1e-12) return null;

    // plane equation: n . p = totalPlaneD -> n . (p - (0, yApex, 0)) = totalPlaneD - yApex * ny
    const planeD = totalPlaneD - yApex * ny;

    const ax = nx * kx;
    const az = nz * kz;
    const A = Math.hypot(ax, az);
    const thetaA = Math.atan2(az, ax);

    const invKx2 = 1 / (kx * kx);
    const invKz2 = 1 / (kz * kz);
    const q0x = planeD * nx;
    const q0y = planeD * ny;
    const q0z = planeD * nz;
    const bilinearM = (bx, by, bz, cx, cy, cz) => (
      bx * cx * invKx2 + bz * cz * invKz2 - by * cy
    );
    const qA = bilinearM(u.x, u.y, u.z, u.x, u.y, u.z);
    const qB = bilinearM(u.x, u.y, u.z, v.x, v.y, v.z);
    const qC = bilinearM(v.x, v.y, v.z, v.x, v.y, v.z);
    const qD = bilinearM(u.x, u.y, u.z, q0x, q0y, q0z);
    const qE = bilinearM(v.x, v.y, v.z, q0x, q0y, q0z);
    const qF = bilinearM(q0x, q0y, q0z, q0x, q0y, q0z);

    const trace2 = qA + qC;
    const det2 = qA * qC - qB * qB;
    const disc2 = Math.hypot(qA - qC, 2 * qB);
    let lambda1;
    let lambda2;
    if (trace2 >= 0) {
      lambda1 = 0.5 * (trace2 + disc2);
      lambda2 = lambda1 !== 0 ? det2 / lambda1 : 0;
    } else {
      lambda2 = 0.5 * (trace2 - disc2);
      lambda1 = lambda2 !== 0 ? det2 / lambda2 : 0;
    }
    const delta3 = (
      qA * (qC * qF - qE * qE)
      - qB * (qB * qF - qD * qE)
      + qD * (qB * qE - qC * qD)
    );

    const computeHyperbolicEccentricity = () => {
      const kRhs = Math.abs(det2) > 1e-24 && Math.abs(delta3) > 1e-24 ? -delta3 / det2 : -1;
      const lambdaPos = Math.max(lambda1, lambda2);
      const lambdaNeg = Math.min(lambda1, lambda2);
      const lambdaTrans = kRhs > 0 ? lambdaPos : lambdaNeg;
      const lambdaConj = kRhs > 0 ? lambdaNeg : lambdaPos;
      if (Math.abs(lambdaConj) <= 1e-24) return 1;
      return Math.sqrt(1 + Math.abs(lambdaTrans) / Math.abs(lambdaConj));
    };

    const pointAt = (theta, yRel) => ({
      x: normZero(kx * yRel * Math.cos(theta)),
      y: normZero(yApex + yRel),
      z: normZero(kz * yRel * Math.sin(theta)),
    });

    if (Math.abs(planeD) <= 1e-7) {
      if (Math.abs(ny) > A + 1e-5) {
        return {
          kind: 'degenerate-point',
          branches: [[{ x: 0, y: normZero(yApex), z: 0 }]],
          planeCorners,
          eccentricity: 0,
          closed: false,
        };
      }
      if (Math.abs(Math.abs(ny) - A) <= 1e-5) {
        const theta0 = ny >= 0 ? thetaA + Math.PI : thetaA;
        return {
          kind: 'degenerate-lines',
          branches: [[pointAt(theta0, yMin), pointAt(theta0, yMax)]],
          planeCorners,
          eccentricity: 1,
          closed: false,
        };
      }
      const delta = Math.acos(clamp(-ny / Math.max(1e-12, A), -1, 1));
      const t1 = thetaA + delta;
      const t2 = thetaA - delta;
      return {
        kind: 'degenerate-lines',
        branches: [
          [pointAt(t1, yMin), pointAt(t1, yMax)],
          [pointAt(t2, yMin), pointAt(t2, yMax)],
        ],
        planeCorners,
        eccentricity: normZero(computeHyperbolicEccentricity()),
        closed: false,
      };
    }

    let kind;
    let eccentricity;
    const absNy = Math.abs(ny);
    if (absNy > A + 1e-5) {
      const isCircle = A < 1e-6 && Math.abs(kx - kz) < 1e-6;
      kind = isCircle ? 'circle' : 'ellipse';
      if (isCircle) {
        eccentricity = 0;
      } else {
        const absMin = Math.min(Math.abs(lambda1), Math.abs(lambda2));
        const absMax = Math.max(Math.abs(lambda1), Math.abs(lambda2));
        eccentricity = absMax > 0 ? Math.sqrt(Math.max(0, 1 - absMin / absMax)) : 0;
      }
    } else if (Math.abs(absNy - A) <= 1e-5) {
      kind = 'parabola';
      eccentricity = 1;
    } else {
      kind = 'hyperbola';
      eccentricity = computeHyperbolicEccentricity();
    }

    const absD = Math.abs(planeD);
    const intervals = [];

    if (yMax > 0) {
      const dUpperLim = absD / yMax;
      const upperIv = planeD > 0
        ? solveCosGe(ny, A, dUpperLim)
        : solveCosLe(ny, A, dUpperLim);
      if (upperIv) intervals.push(upperIv);
    }

    if (yMin < 0) {
      const dLowerLim = absD / Math.abs(yMin);
      const lowerIv = planeD > 0
        ? solveCosLe(ny, A, dLowerLim)
        : solveCosGe(ny, A, dLowerLim);
      if (lowerIv) intervals.push(lowerIv);
    }

    const branches = [];
    let isClosedLoop = false;

    for (const iv of intervals) {
      const pts = [];
      if (iv.closed) {
        isClosedLoop = true;
        for (let i = 0; i <= samples; i++) {
          const theta = thetaA + iv.uStart + (i / samples) * (iv.uEnd - iv.uStart);
          const denom = ny + A * Math.cos(theta - thetaA);
          if (Math.abs(denom) < 1e-12) continue;
          const yRel = clamp(planeD / denom, yMin, yMax);
          pts.push(pointAt(theta, yRel));
        }
      } else {
        for (let i = 0; i < samples; i++) {
          const theta = thetaA + iv.uStart + (i / (samples - 1)) * (iv.uEnd - iv.uStart);
          const denom = ny + A * Math.cos(theta - thetaA);
          if (Math.abs(denom) < 1e-12) continue;
          const yRel = clamp(planeD / denom, yMin, yMax);
          pts.push(pointAt(theta, yRel));
        }
      }
      if (pts.length >= 2) {
        branches.push(pts);
      }
    }

    return {
      kind,
      branches,
      planeCorners,
      eccentricity: normZero(Number.isFinite(eccentricity) ? eccentricity : 0),
      closed: isClosedLoop && branches.length === 1 && (kind === 'circle' || kind === 'ellipse'),
    };
  }

  getConicSection() {
    const isDouble = this.shape === 'doublecone' || this.shape === 'double-cone';
    const isSingle = this.shape === 'cone';
    if (
      (this.vertices && this.faces)
      || (!isDouble && !isSingle)
      || !this.showSlice
      || this.width <= 0
      || this.height <= 0
      || this.depth <= 0
    ) {
      return null;
    }

    const samples = Math.round(toFinite(this.sliceSamples, 96));
    if (samples < 16) {
      throw new RangeError('Iso3D sliceSamples must be >= 16');
    }

    const basis = this._getCuttingPlaneBasis();
    return this._computeConicForPlane(basis, samples, this.slicePlaneSize);
  }

  addVector(vecSpec) {
    const normalized = normalizeVectorSpec(vecSpec, this.vectors.length);
    this.vectors.push(normalized);
    return this;
  }

  setTorqueSystem(spec) {
    if (spec === null || spec === undefined) {
      this.torqueSpec = null;
      return this;
    }
    this.torqueSpec = normalizeTorqueSpec(spec);
    return this;
  }

  getResolvedVectors() {
    const out = [];
    if (Array.isArray(this.vectors)) {
      for (let i = 0; i < this.vectors.length; i++) {
        const v = normalizeVectorSpec(this.vectors[i], i);
        out.push(v);
      }
    }
    if (this.torqueSpec) {
      const ts = normalizeTorqueSpec(this.torqueSpec);
      const o = ts.origin;
      const rEnd = {
        x: normZero(o.x + ts.r.x),
        y: normZero(o.y + ts.r.y),
        z: normZero(o.z + ts.r.z),
      };
      out.push({
        id: 'torque_r',
        from: { ...o },
        to: rEnd,
        color: ts.rColor,
        strokeWidth: ts.strokeWidth,
        headSize: ts.headSize,
        headAngle: Math.PI / 7,
        label: ts.rLabel,
        labelColor: ts.rColor,
        showSpinArc: false,
        spinArcRadius: 0,
      });

      const fEnd = {
        x: normZero(rEnd.x + ts.F.x),
        y: normZero(rEnd.y + ts.F.y),
        z: normZero(rEnd.z + ts.F.z),
      };
      out.push({
        id: 'torque_F',
        from: { ...rEnd },
        to: fEnd,
        color: ts.fColor,
        strokeWidth: ts.strokeWidth,
        headSize: ts.headSize,
        headAngle: Math.PI / 7,
        label: ts.fLabel,
        labelColor: ts.fColor,
        showSpinArc: false,
        spinArcRadius: 0,
      });

      const tau = computeTorque(ts.r, ts.F);
      let effScale = ts.torqueScale;
      if (effScale === null || effScale === undefined) {
        const lenR = Math.hypot(ts.r.x, ts.r.y, ts.r.z);
        const lenF = Math.hypot(ts.F.x, ts.F.y, ts.F.z);
        const refLen = Math.min(140, Math.max(lenR, lenF, 60));
        effScale = tau.magnitude > 1e-9 ? Math.min(1, refLen / tau.magnitude) : 1;
      }
      const tauEnd = {
        x: normZero(o.x + tau.x * effScale),
        y: normZero(o.y + tau.y * effScale),
        z: normZero(o.z + tau.z * effScale),
      };
      out.push({
        id: 'torque_tau',
        from: { ...o },
        to: tauEnd,
        color: ts.torqueColor,
        strokeWidth: ts.strokeWidth,
        headSize: ts.headSize,
        headAngle: Math.PI / 7,
        label: ts.torqueLabel,
        labelColor: ts.torqueColor,
        showSpinArc: Boolean(ts.showSpinArc) && tau.magnitude >= 1e-9,
        spinArcRadius: ts.spinArcRadius,
      });

      if (ts.L) {
        const lMag = Math.hypot(ts.L.x, ts.L.y, ts.L.z);
        const lEnd = {
          x: normZero(o.x + ts.L.x),
          y: normZero(o.y + ts.L.y),
          z: normZero(o.z + ts.L.z),
        };
        out.push({
          id: 'torque_L',
          from: { ...o },
          to: lEnd,
          color: ts.lColor,
          strokeWidth: ts.strokeWidth,
          headSize: ts.headSize,
          headAngle: Math.PI / 7,
          label: ts.lLabel,
          labelColor: ts.lColor,
          showSpinArc: Boolean(ts.showSpinArc) && lMag >= 1e-9,
          spinArcRadius: ts.spinArcRadius * 0.85,
        });
      }
    }
    return out;
  }

  _computeSlicePolygon(mesh) {
    if (!this.showSlice || mesh.vertices.length < 3 || mesh.faces.length === 0) {
      return null;
    }

    // Plane normal tilted around X by sliceTilt; horizontal y = sliceY when tilt = 0
    const nx = 0;
    const ny = Math.cos(this.sliceTilt);
    const nz = Math.sin(this.sliceTilt);
    const planeD = this.sliceY * ny;

    const edgeSet = new Set();
    const edges = [];
    for (const face of mesh.faces) {
      if (!Array.isArray(face) || face.length < 2) continue;
      for (let i = 0; i < face.length; i++) {
        const a = face[i];
        const b = face[(i + 1) % face.length];
        if (a === b || !mesh.vertices[a] || !mesh.vertices[b]) continue;
        const lo = Math.min(a, b);
        const hi = Math.max(a, b);
        const key = `${lo}_${hi}`;
        if (!edgeSet.has(key)) {
          edgeSet.add(key);
          edges.push([lo, hi]);
        }
      }
    }

    const pts = [];
    const addUnique = (p) => {
      for (const existing of pts) {
        if (Math.hypot(existing.x - p.x, existing.y - p.y, existing.z - p.z) < 1e-4) {
          return;
        }
      }
      pts.push(p);
    };

    for (const [ia, ib] of edges) {
      const a = mesh.vertices[ia];
      const b = mesh.vertices[ib];
      if (!a || !b) continue;
      const da = a.x * nx + a.y * ny + a.z * nz - planeD;
      const db = b.x * nx + b.y * ny + b.z * nz - planeD;
      if ((da <= 1e-7 && db >= -1e-7) || (da >= -1e-7 && db <= 1e-7)) {
        const diff = da - db;
        if (Math.abs(diff) < 1e-9) {
          if (Math.abs(da) <= 1e-6) {
            addUnique({ x: a.x, y: a.y, z: a.z });
            addUnique({ x: b.x, y: b.y, z: b.z });
          }
        } else {
          const t = clamp(da / diff, 0, 1);
          addUnique({
            x: a.x + (b.x - a.x) * t,
            y: a.y + (b.y - a.y) * t,
            z: a.z + (b.z - a.z) * t,
          });
        }
      }
    }

    if (pts.length < 3) return null;

    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (const p of pts) {
      cx += p.x;
      cy += p.y;
      cz += p.z;
    }
    cx /= pts.length;
    cy /= pts.length;
    cz /= pts.length;

    // Build orthonormal basis (u, v) on cutting plane
    const { u, v } = buildOrthonormalBasis(nx, ny, nz);

    pts.sort((p1, p2) => {
      const dx1 = p1.x - cx;
      const dy1 = p1.y - cy;
      const dz1 = p1.z - cz;
      const dx2 = p2.x - cx;
      const dy2 = p2.y - cy;
      const dz2 = p2.z - cz;
      const a1 = Math.atan2(dx1 * v.x + dy1 * v.y + dz1 * v.z, dx1 * u.x + dy1 * u.y + dz1 * u.z);
      const a2 = Math.atan2(dx2 * v.x + dy2 * v.y + dz2 * v.z, dx2 * u.x + dy2 * u.y + dz2 * u.z);
      return a1 - a2;
    });

    return pts;
  }

  _computeSlicePolygonForBasis(mesh, nx, ny, nz, planeD) {
    if (!mesh || mesh.vertices.length < 3 || mesh.faces.length === 0) {
      return null;
    }
    const edgeSet = new Set();
    const edges = [];
    for (const face of mesh.faces) {
      if (!Array.isArray(face) || face.length < 2) continue;
      for (let i = 0; i < face.length; i++) {
        const a = face[i];
        const b = face[(i + 1) % face.length];
        if (a === b || !mesh.vertices[a] || !mesh.vertices[b]) continue;
        const lo = Math.min(a, b);
        const hi = Math.max(a, b);
        const key = `${lo}_${hi}`;
        if (!edgeSet.has(key)) {
          edgeSet.add(key);
          edges.push([lo, hi]);
        }
      }
    }

    const pts = [];
    const addUnique = (p) => {
      for (const existing of pts) {
        if (Math.hypot(existing.x - p.x, existing.y - p.y, existing.z - p.z) < 1e-4) {
          return;
        }
      }
      pts.push(p);
    };

    for (const [ia, ib] of edges) {
      const a = mesh.vertices[ia];
      const b = mesh.vertices[ib];
      if (!a || !b) continue;
      const da = a.x * nx + a.y * ny + a.z * nz - planeD;
      const db = b.x * nx + b.y * ny + b.z * nz - planeD;
      if ((da <= 1e-7 && db >= -1e-7) || (da >= -1e-7 && db <= 1e-7)) {
        const diff = da - db;
        if (Math.abs(diff) < 1e-9) {
          if (Math.abs(da) <= 1e-6) {
            addUnique({ x: a.x, y: a.y, z: a.z });
            addUnique({ x: b.x, y: b.y, z: b.z });
          }
        } else {
          const t = clamp(da / diff, 0, 1);
          addUnique({
            x: normZero(a.x + (b.x - a.x) * t),
            y: normZero(a.y + (b.y - a.y) * t),
            z: normZero(a.z + (b.z - a.z) * t),
          });
        }
      }
    }

    if (pts.length < 3) return null;

    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (const p of pts) {
      cx += p.x;
      cy += p.y;
      cz += p.z;
    }
    cx /= pts.length;
    cy /= pts.length;
    cz /= pts.length;

    const { u, v } = buildOrthonormalBasis(nx, ny, nz);
    pts.sort((p1, p2) => {
      const dx1 = p1.x - cx;
      const dy1 = p1.y - cy;
      const dz1 = p1.z - cz;
      const dx2 = p2.x - cx;
      const dy2 = p2.y - cy;
      const dz2 = p2.z - cz;
      const a1 = Math.atan2(dx1 * v.x + dy1 * v.y + dz1 * v.z, dx1 * u.x + dy1 * u.y + dz1 * u.z);
      const a2 = Math.atan2(dx2 * v.x + dy2 * v.y + dz2 * v.z, dx2 * u.x + dy2 * u.y + dz2 * u.z);
      return a1 - a2;
    });
    return pts;
  }

  _computePlaneSurfaceIntersection(kind, planeNormal, planeD, samples = 96) {
    const W = toNonNeg(this.width, 0);
    const H = toNonNeg(this.height, 0);
    const D = toNonNeg(this.depth, 0);
    if (W <= 0 || H <= 0 || D <= 0) {
      return { branches: [], closed: false };
    }

    const n = normalizeVec3(planeNormal.x, planeNormal.y, planeNormal.z);
    const d = toFinite(planeD, 0);

    if (kind === 'plane-sphere') {
      const rx = W * 0.5;
      const ry = H * 0.5;
      const rz = D * 0.5;
      const mx = n.x * rx;
      const my = n.y * ry;
      const mz = n.z * rz;
      const mLen = Math.hypot(mx, my, mz);
      if (!Number.isFinite(mLen) || mLen < 1e-12) return { branches: [], closed: false };
      const dNorm = d / mLen;
      if (Math.abs(dNorm) > 1 + 1e-9) return { branches: [], closed: false };
      const rad = Math.sqrt(Math.max(0, 1 - dNorm * dNorm));
      if (rad < 1e-6) {
        const mHat = normalizeVec3(mx, my, mz);
        return {
          branches: [[{
            x: normZero(dNorm * mHat.x * rx),
            y: normZero(dNorm * mHat.y * ry),
            z: normZero(dNorm * mHat.z * rz),
          }]],
          closed: false,
        };
      }
      const { nx: hx, ny: hy, nz: hz, u, v } = buildOrthonormalBasis(mx / mLen, my / mLen, mz / mLen);
      const pts = [];
      for (let i = 0; i <= samples; i++) {
        const theta = (i / samples) * Math.PI * 2;
        const ct = Math.cos(theta);
        const st = Math.sin(theta);
        const qx = dNorm * hx + rad * (ct * u.x + st * v.x);
        const qy = dNorm * hy + rad * (ct * u.y + st * v.y);
        const qz = dNorm * hz + rad * (ct * u.z + st * v.z);
        pts.push({
          x: normZero(qx * rx),
          y: normZero(qy * ry),
          z: normZero(qz * rz),
        });
      }
      return { branches: [pts], closed: true };
    }

    if (kind === 'plane-cylinder') {
      const rx = W * 0.5;
      const rz = D * 0.5;
      const hh = H * 0.5;
      if (Math.abs(n.y) > 1e-7) {
        const ax = n.x * rx;
        const az = n.z * rz;
        const amp = Math.hypot(ax, az);
        const phi0 = Math.atan2(az, ax);
        const solveCapCrossing = (capY, thetaEst) => {
          if (amp > 1e-12) {
            const rhs = d - n.y * capY;
            if (Math.abs(rhs) <= amp + 1e-9) {
              const delta = Math.acos(clamp(rhs / amp, -1, 1));
              const c1 = phi0 - delta;
              const c2 = phi0 + delta;
              const angDist = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
              const best = angDist(c1, thetaEst) <= angDist(c2, thetaEst) ? c1 : c2;
              return {
                x: normZero(rx * Math.cos(best)),
                y: normZero(capY),
                z: normZero(rz * Math.sin(best)),
              };
            }
          }
          return {
            x: normZero(rx * Math.cos(thetaEst)),
            y: normZero(capY),
            z: normZero(rz * Math.sin(thetaEst)),
          };
        };

        const branches = [];
        let cur = [];
        let allInside = true;
        let prevTheta = 0;
        let prevY = 0;
        let prevInside = false;

        for (let i = 0; i <= samples; i++) {
          const theta = (i / samples) * Math.PI * 2;
          const x = rx * Math.cos(theta);
          const z = rz * Math.sin(theta);
          const y = (d - n.x * x - n.z * z) / n.y;
          const inside = y >= -hh - 1e-6 && y <= hh + 1e-6;

          if (i > 0 && inside !== prevInside) {
            const capY = (prevY > hh || y > hh) ? hh : -hh;
            const denomY = y - prevY;
            const tCross = Math.abs(denomY) > 1e-12 ? clamp((capY - prevY) / denomY, 0, 1) : 0.5;
            const crossPt = solveCapCrossing(capY, prevTheta + (theta - prevTheta) * tCross);
            if (inside) {
              cur = [crossPt];
            } else {
              cur.push(crossPt);
              if (cur.length >= 2) branches.push(cur);
              cur = [];
            }
          }

          if (inside) {
            cur.push({ x: normZero(x), y: normZero(clamp(y, -hh, hh)), z: normZero(z) });
          } else {
            allInside = false;
          }

          prevTheta = theta;
          prevY = y;
          prevInside = inside;
        }
        if (cur.length >= 2) branches.push(cur);

        if (!allInside && branches.length >= 2) {
          const firstPt = branches[0][0];
          const lastBr = branches[branches.length - 1];
          const lastPt = lastBr[lastBr.length - 1];
          if (Math.hypot(firstPt.x - lastPt.x, firstPt.y - lastPt.y, firstPt.z - lastPt.z) < 1e-4) {
            branches.pop();
            branches[0] = lastBr.concat(branches[0].slice(1));
          }
        }
        return { branches, closed: allInside && branches.length === 1 };
      }
      // Vertical cutting plane intersecting cylinder walls
      const ax = n.x * rx;
      const az = n.z * rz;
      const aLen = Math.hypot(ax, az);
      if (aLen < 1e-12 || Math.abs(d) > aLen + 1e-9) return { branches: [], closed: false };
      const phi0 = Math.atan2(az, ax);
      const delta = Math.acos(clamp(d / aLen, -1, 1));
      const branches = [];
      for (const ang of [phi0 - delta, phi0 + delta]) {
        const x = normZero(rx * Math.cos(ang));
        const z = normZero(rz * Math.sin(ang));
        branches.push([
          { x, y: normZero(-hh), z },
          { x, y: normZero(hh), z },
        ]);
      }
      return { branches, closed: false };
    }

    if (kind === 'plane-cone') {
      const basis = buildOrthonormalBasis(n.x, n.y, n.z);
      const conic = this._computeConicForPlane({ ...basis, totalPlaneD: d }, samples, this.slicePlaneSize);
      return conic ? { branches: conic.branches, closed: conic.closed } : { branches: [], closed: false };
    }

    if (kind === 'plane-box') {
      const boxMesh = buildBoxMesh(W, H, D);
      const poly = this._computeSlicePolygonForBasis(boxMesh, n.x, n.y, n.z, d);
      if (!poly || poly.length < 3) return { branches: [], closed: false };
      const closedPoly = poly.concat([{ ...poly[0] }]);
      return { branches: [closedPoly], closed: true };
    }

    return { branches: [], closed: false };
  }

  _computeSlicePlanesData(mesh) {
    if (!Array.isArray(this.slicePlanes) || this.slicePlanes.length === 0) return [];
    const W = toNonNeg(this.width, 0);
    const H = toNonNeg(this.height, 0);
    const D = toNonNeg(this.depth, 0);
    const isCone = this.shape === 'cone' || this.shape === 'doublecone' || this.shape === 'double-cone';
    const result = [];

    for (const sp of this.slicePlanes) {
      if (!sp || sp.visible === false) continue;
      const basis = this._getCuttingPlaneBasisFor(sp);
      const span = sp.planeSize !== null && sp.planeSize !== undefined
        ? sp.planeSize
        : Math.max(W, D, 1) * 1.15;
      const pc = {
        x: basis.nx * basis.totalPlaneD,
        y: basis.ny * basis.totalPlaneD,
        z: basis.nz * basis.totalPlaneD,
      };
      const planeCorners = [
        { x: normZero(pc.x - span * basis.u.x - span * basis.v.x), y: normZero(pc.y - span * basis.u.y - span * basis.v.y), z: normZero(pc.z - span * basis.u.z - span * basis.v.z) },
        { x: normZero(pc.x + span * basis.u.x - span * basis.v.x), y: normZero(pc.y + span * basis.u.y - span * basis.v.y), z: normZero(pc.z + span * basis.u.z - span * basis.v.z) },
        { x: normZero(pc.x + span * basis.u.x + span * basis.v.x), y: normZero(pc.y + span * basis.u.y + span * basis.v.y), z: normZero(pc.z + span * basis.u.z + span * basis.v.z) },
        { x: normZero(pc.x - span * basis.u.x + span * basis.v.x), y: normZero(pc.y - span * basis.u.y + span * basis.v.y), z: normZero(pc.z - span * basis.u.z + span * basis.v.z) },
      ];

      let branches = [];
      let closed = false;
      let kind = 'polygon';

      if (!(this.vertices && this.faces) && isCone && W > 0 && H > 0 && D > 0) {
        const conic = this._computeConicForPlane(basis, sp.samples, sp.planeSize);
        if (conic) {
          branches = conic.branches;
          closed = conic.closed;
          kind = conic.kind;
        }
      } else if (!(this.vertices && this.faces) && this.shape === 'sphere') {
        const ix = this._computePlaneSurfaceIntersection(
          'plane-sphere',
          { x: basis.nx, y: basis.ny, z: basis.nz },
          basis.totalPlaneD,
          sp.samples,
        );
        branches = ix.branches;
        closed = ix.closed;
        kind = (branches.length === 1 && branches[0]?.length === 1) ? 'degenerate-point' : 'circle';
      } else if (!(this.vertices && this.faces) && this.shape === 'cylinder') {
        const ix = this._computePlaneSurfaceIntersection(
          'plane-cylinder',
          { x: basis.nx, y: basis.ny, z: basis.nz },
          basis.totalPlaneD,
          sp.samples,
        );
        branches = ix.branches;
        closed = ix.closed;
        kind = 'ellipse';
      } else if (mesh && mesh.vertices.length >= 3 && mesh.faces.length > 0) {
        const poly = this._computeSlicePolygonForBasis(mesh, basis.nx, basis.ny, basis.nz, basis.totalPlaneD);
        if (poly && poly.length >= 3) {
          branches = [poly];
          closed = true;
        }
      }

      const rotCenter = this._rotatePoint(pc.x, pc.y, pc.z);
      result.push({
        spec: sp,
        kind,
        planeCorners,
        branches,
        closed,
        cz: rotCenter.rz,
      });
    }

    result.sort((a, b) => a.cz - b.cz);
    return result;
  }

  _isPointOccludedByMesh(pt3d, rotatedVerts, mesh, projectedVerts = null) {
    if (!mesh || !Array.isArray(mesh.faces) || mesh.faces.length === 0 || !rotatedVerts || rotatedVerts.length === 0) {
      return false;
    }
    const rotPt = this._rotatePoint(pt3d.x, pt3d.y, pt3d.z);
    const projPt = this.project(pt3d.x, pt3d.y, pt3d.z);
    const projVerts = projectedVerts ?? mesh.vertices.map((v) => this.project(v.x, v.y, v.z));
    const tol = Math.max(1.5, Math.max(toNonNeg(this.width, 0), toNonNeg(this.height, 0), toNonNeg(this.depth, 0)) * 0.015);

    for (let fIdx = 0; fIdx < mesh.faces.length; fIdx++) {
      const face = mesh.faces[fIdx];
      if (!Array.isArray(face) || face.length < 3) continue;
      if (!face.every((idx) => rotatedVerts[idx] && projVerts[idx])) continue;

      const r0 = rotatedVerts[face[0]];
      const r1 = rotatedVerts[face[1]];
      const r2 = rotatedVerts[face[2]];
      const n = cross3(
        r1.rx - r0.rx,
        r1.ry - r0.ry,
        r1.rz - r0.rz,
        r2.rx - r0.rx,
        r2.ry - r0.ry,
        r2.rz - r0.rz,
      );
      const nLen = Math.hypot(n.x, n.y, n.z);
      if (nLen < 1e-12) continue;
      const nz = n.z / nLen;
      if (mesh.closed && nz <= 1e-9) continue;

      let fMinX = Infinity;
      let fMinY = Infinity;
      let fMaxX = -Infinity;
      let fMaxY = -Infinity;
      for (let i = 0; i < face.length; i++) {
        const pv = projVerts[face[i]];
        if (pv.x < fMinX) fMinX = pv.x;
        if (pv.y < fMinY) fMinY = pv.y;
        if (pv.x > fMaxX) fMaxX = pv.x;
        if (pv.y > fMaxY) fMaxY = pv.y;
      }
      if (projPt.x < fMinX - 1e-4 || projPt.x > fMaxX + 1e-4 || projPt.y < fMinY - 1e-4 || projPt.y > fMaxY + 1e-4) {
        continue;
      }

      const p0 = projVerts[face[0]];
      for (let k = 1; k < face.length - 1; k++) {
        const pk = projVerts[face[k]];
        const pk1 = projVerts[face[k + 1]];
        const rk = rotatedVerts[face[k]];
        const rk1 = rotatedVerts[face[k + 1]];
        const denom = (pk.x - p0.x) * (pk1.y - p0.y) - (pk1.x - p0.x) * (pk.y - p0.y);
        if (Math.abs(denom) < 1e-9) continue;

        const w0 = ((pk.x - projPt.x) * (pk1.y - projPt.y) - (pk1.x - projPt.x) * (pk.y - projPt.y)) / denom;
        const w1 = ((pk1.x - projPt.x) * (p0.y - projPt.y) - (p0.x - projPt.x) * (pk1.y - projPt.y)) / denom;
        const w2 = 1 - w0 - w1;
        if (w0 >= -1e-4 && w1 >= -1e-4 && w2 >= -1e-4) {
          const faceZ = w0 * r0.rz + w1 * rk.rz + w2 * rk1.rz;
          if (faceZ > rotPt.rz + tol) {
            return true;
          }
        }
      }
    }
    return false;
  }

  getIntersections() {
    if (!Array.isArray(this.intersections) || this.intersections.length === 0) return [];
    const mesh = this._getMesh();
    const hasMesh = mesh.vertices.length > 0 && mesh.faces.length > 0;
    const rotated = hasMesh ? mesh.vertices.map((v) => this._rotatePoint(v.x, v.y, v.z)) : [];
    const projected = hasMesh ? mesh.vertices.map((v) => this.project(v.x, v.y, v.z)) : [];
    const out = [];

    for (let idx = 0; idx < this.intersections.length; idx++) {
      const ix = this.intersections[idx];
      if (!ix || ix.visible === false) continue;
      let branches = [];
      let closed = ix.closed;
      const customSampleFn = ix.kind === 'custom'
        ? (typeof ix.sampleFn === 'function'
          ? ix.sampleFn
          : (this._intersectionSampleFns?.get(`${ix.id}#${idx}`)
            ?? this._intersectionSampleFns?.get(ix.id)
            ?? this._intersectionSampleFns?.get(idx)
            ?? null))
        : null;
      if (ix.kind === 'custom' && typeof customSampleFn === 'function') {
        const pts = [];
        const denom = closed ? ix.samples : Math.max(1, ix.samples - 1);
        const count = closed ? ix.samples + 1 : ix.samples;
        for (let i = 0; i < count; i++) {
          const u = i / denom;
          const raw = customSampleFn(u);
          if (raw && typeof raw === 'object') {
            const px = Array.isArray(raw) ? raw[0] : raw.x;
            const py = Array.isArray(raw) ? raw[1] : raw.y;
            const pz = Array.isArray(raw) ? raw[2] : raw.z;
            if (Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz)) {
              pts.push({ x: normZero(px), y: normZero(py), z: normZero(pz) });
            }
          }
        }
        if (pts.length >= 2) branches = [pts];
      } else {
        const res = this._computePlaneSurfaceIntersection(ix.kind, ix.plane.normal, ix.plane.d, ix.samples);
        branches = res.branches;
        closed = res.closed;
      }

      const projectedBranches = branches.map((br) => br.map((pt) => {
        const p2 = this.project(pt.x, pt.y, pt.z);
        const occluded = (ix.depthOcclude && hasMesh)
          ? this._isPointOccludedByMesh(pt, rotated, mesh, projected)
          : false;
        return { x: p2.x, y: p2.y, z: p2.z, occluded };
      }));

      out.push({
        id: ix.id,
        kind: ix.kind,
        closed,
        branches,
        projectedBranches,
        color: ix.color,
        hiddenColor: ix.hiddenColor,
        hiddenOpacity: ix.hiddenOpacity,
        hiddenDash: ix.hiddenDash,
        strokeWidth: ix.strokeWidth,
        depthOcclude: ix.depthOcclude,
      });
    }

    return out;
  }

  _computeLabelAnchor(p0, p1) {
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const len2d = Math.hypot(dx, dy);
    if (len2d >= 1e-9) {
      return {
        x: p1.x + (dx / len2d) * 14,
        y: p1.y + (dy / len2d) * 14,
      };
    }
    return {
      x: p1.x,
      y: p1.y - Math.max(12, this.fontSize * 0.8),
    };
  }

  getLocalBounds() {
    const mesh = this._getMesh();
    const resolvedVectors = this.getResolvedVectors();
    const hasSlicePlanes = Array.isArray(this.slicePlanes) && this.slicePlanes.length > 0;
    const hasIntersections = Array.isArray(this.intersections) && this.intersections.length > 0;
    if (mesh.vertices.length === 0 && resolvedVectors.length === 0 && !hasSlicePlanes && !hasIntersections) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    const expand = (px, py) => {
      if (!Number.isFinite(px) || !Number.isFinite(py)) return;
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    };

    for (const v of mesh.vertices) {
      const p = this.project(v.x, v.y, v.z);
      expand(p.x, p.y);
    }

    const conic = this.getConicSection();
    if (conic) {
      for (const branch of conic.branches) {
        for (const pt of branch) {
          const p = this.project(pt.x, pt.y, pt.z);
          expand(p.x, p.y);
        }
      }
      if (this.showSlicePlane) {
        for (const pt of conic.planeCorners) {
          const p = this.project(pt.x, pt.y, pt.z);
          expand(p.x, p.y);
        }
      }
    } else {
      const slicePts = this._computeSlicePolygon(mesh);
      if (slicePts) {
        for (const v of slicePts) {
          const p = this.project(v.x, v.y, v.z);
          expand(p.x, p.y);
        }
      }
    }

    if (hasSlicePlanes) {
      const spList = this._computeSlicePlanesData(mesh);
      for (const spData of spList) {
        if (spData.spec.showSlicePlane) {
          for (const pt of spData.planeCorners) {
            const p = this.project(pt.x, pt.y, pt.z);
            expand(p.x, p.y);
          }
        }
        for (const branch of spData.branches) {
          for (const pt of branch) {
            const p = this.project(pt.x, pt.y, pt.z);
            expand(p.x, p.y);
          }
        }
      }
    }

    if (hasIntersections) {
      const ixList = this.getIntersections();
      for (const ix of ixList) {
        for (const br of ix.projectedBranches) {
          for (const pt of br) {
            expand(pt.x, pt.y);
          }
        }
      }
    }

    for (const vec of resolvedVectors) {
      const p0 = this.project(vec.from.x, vec.from.y, vec.from.z);
      const p1 = this.project(vec.to.x, vec.to.y, vec.to.z);
      expand(p0.x, p0.y);
      expand(p1.x, p1.y);

      const dx = p1.x - p0.x;
      const dy = p1.y - p0.y;
      const len2d = Math.hypot(dx, dy);
      if (len2d >= 1e-9) {
        const ang = Math.atan2(dy, dx);
        const headLen = Math.min(vec.headSize, len2d * 0.45);
        if (headLen > 0.5) {
          const a1 = ang - vec.headAngle;
          const a2 = ang + vec.headAngle;
          expand(p1.x - headLen * Math.cos(a1), p1.y - headLen * Math.sin(a1));
          expand(p1.x - headLen * Math.cos(a2), p1.y - headLen * Math.sin(a2));
        }
      } else {
        expand(p0.x - 3, p0.y - 3);
        expand(p0.x + 3, p0.y + 3);
      }

      if (vec.showSpinArc) {
        const arc3d = buildSpinArcPoints3D(vec);
        if (arc3d && arc3d.length >= 2) {
          let prev = null;
          let last = null;
          for (const ap of arc3d) {
            const sp = this.project(ap.x, ap.y, ap.z);
            expand(sp.x, sp.y);
            prev = last;
            last = sp;
          }
          if (prev && last) {
            const tdx = last.x - prev.x;
            const tdy = last.y - prev.y;
            if (Math.hypot(tdx, tdy) >= 1e-9) {
              const tang = Math.atan2(tdy, tdx);
              const arcHead = Math.min(vec.headSize * 0.7, 9);
              expand(last.x - arcHead * Math.cos(tang - vec.headAngle), last.y - arcHead * Math.sin(tang - vec.headAngle));
              expand(last.x - arcHead * Math.cos(tang + vec.headAngle), last.y - arcHead * Math.sin(tang + vec.headAngle));
            }
          }
        }
      }

      if (vec.label) {
        const anchor = this._computeLabelAnchor(p0, p1);
        const box = estimateLabelBox(vec.label, this.fontSize);
        expand(anchor.x - box.width * 0.5, anchor.y - box.height * 0.5);
        expand(anchor.x + box.width * 0.5, anchor.y + box.height * 0.5);
      }
    }

    if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }
    return {
      x: normZero(minX),
      y: normZero(minY),
      width: normZero(Math.max(0, maxX - minX)),
      height: normZero(Math.max(0, maxY - minY)),
    };
  }

  _drawDot(ctx, x, y, r) {
    ctx.beginPath();
    if (typeof ctx.arc === 'function') {
      ctx.arc(x, y, r, 0, Math.PI * 2);
    } else {
      ctx.moveTo(x - r, y);
      ctx.lineTo(x, y - r);
      ctx.lineTo(x + r, y);
      ctx.lineTo(x, y + r);
      ctx.closePath();
    }
    ctx.fill();
  }

  draw(ctx) {
    const mesh = this._getMesh();
    const resolvedVectors = this.getResolvedVectors();
    const hasMesh = mesh.vertices.length > 0 && mesh.faces.length > 0;
    const hasSlicePlanes = Array.isArray(this.slicePlanes) && this.slicePlanes.length > 0;
    const hasIntersections = Array.isArray(this.intersections) && this.intersections.length > 0;
    if (!hasMesh && resolvedVectors.length === 0 && !hasSlicePlanes && !hasIntersections) return;

    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    let rotated = [];
    let projected = [];
    if (hasMesh) {
      rotated = new Array(mesh.vertices.length);
      projected = new Array(mesh.vertices.length);
      for (let i = 0; i < mesh.vertices.length; i++) {
        const v = mesh.vertices[i];
        rotated[i] = this._rotatePoint(v.x, v.y, v.z);
        projected[i] = this.project(v.x, v.y, v.z);
      }

      const light = normalizeVec3(-0.5, 0.7, 0.6);
      const halfVec = normalizeVec3(light.x, light.y, light.z + 1);
      const isSmooth = this.shadingMode === 'smooth';
      const isWireframe = this.shadingMode === 'wireframe';

      let vertexNormals = null;
      if (isSmooth) {
        const accum = mesh.vertices.map(() => ({ x: 0, y: 0, z: 0 }));
        for (let fIdx = 0; fIdx < mesh.faces.length; fIdx++) {
          const face = mesh.faces[fIdx];
          if (!Array.isArray(face) || face.length < 3) continue;
          if (!face.every((idx) => rotated[idx])) continue;
          const r0 = rotated[face[0]];
          const r1 = rotated[face[1]];
          const r2 = rotated[face[2]];
          const fn = cross3(
            r1.rx - r0.rx,
            r1.ry - r0.ry,
            r1.rz - r0.rz,
            r2.rx - r0.rx,
            r2.ry - r0.ry,
            r2.rz - r0.rz,
          );
          const fnLen = Math.hypot(fn.x, fn.y, fn.z);
          if (fnLen < 1e-12) continue;
          for (const idx of face) {
            accum[idx].x += fn.x;
            accum[idx].y += fn.y;
            accum[idx].z += fn.z;
          }
        }
        vertexNormals = accum.map((a) => normalizeVec3(a.x, a.y, a.z));
      }

      const renderFaces = [];

      for (let fIdx = 0; fIdx < mesh.faces.length; fIdx++) {
        const face = mesh.faces[fIdx];
        if (!Array.isArray(face) || face.length < 3) continue;
        if (!face.every((idx) => rotated[idx] && projected[idx])) continue;

        const r0 = rotated[face[0]];
        const r1 = rotated[face[1]];
        const r2 = rotated[face[2]];

        const n = cross3(
          r1.rx - r0.rx,
          r1.ry - r0.ry,
          r1.rz - r0.rz,
          r2.rx - r0.rx,
          r2.ry - r0.ry,
          r2.rz - r0.rz,
        );
        const nLen = Math.hypot(n.x, n.y, n.z);
        if (nLen < 1e-12) continue;

        const nx = n.x / nLen;
        const ny = n.y / nLen;
        const nz = n.z / nLen;

        if (this.backfaceCull !== false && mesh.closed && nz <= 1e-9) {
          continue;
        }

        let cz = 0;
        const pts2d = new Array(face.length);
        const vLums = isSmooth ? new Array(face.length) : null;
        for (let i = 0; i < face.length; i++) {
          const idx = face[i];
          cz += rotated[idx].rz;
          pts2d[i] = projected[idx];
          if (isSmooth) {
            const vn = vertexNormals[idx];
            const vNdotL = clamp(vn.x * light.x + vn.y * light.y + vn.z * light.z, -1, 1);
            const vNdotV = clamp(mesh.closed ? vn.z : Math.abs(vn.z), 0, 1);
            const vSpec = Math.pow(clamp(vn.x * halfVec.x + vn.y * halfVec.y + vn.z * halfVec.z, 0, 1), 18)
              * clamp(this.specularIntensity, 0, 0.25);
            vLums[i] = clamp(10 + clamp((vNdotL + 1) * 0.5, 0, 1) * 28 + vNdotV * 6 + vSpec * 48, 10, 62);
          }
        }
        cz /= face.length;

        const effectiveNz = mesh.closed ? nz : Math.abs(nz);
        const ndotl = clamp(
          (nx * light.x + ny * light.y + (mesh.closed ? nz : effectiveNz) * light.z),
          -1,
          1,
        );

        renderFaces.push({ pts2d, cz, ndotl, vLums });
      }

      // Painter's depth sort (back-to-front: smallest z first)
      renderFaces.sort((a, b) => a.cz - b.cz);

      for (const f of renderFaces) {
        ctx.beginPath();
        ctx.moveTo(f.pts2d[0].x, f.pts2d[0].y);
        for (let i = 1; i < f.pts2d.length; i++) {
          ctx.lineTo(f.pts2d[i].x, f.pts2d[i].y);
        }
        ctx.closePath();

        if (!isWireframe) {
          if (this.fill) {
            ctx.fillStyle = this.fill;
          } else if (isSmooth && f.vLums) {
            let cx2 = 0;
            let cy2 = 0;
            let avgLum = 0;
            for (let i = 0; i < f.pts2d.length; i++) {
              cx2 += f.pts2d[i].x;
              cy2 += f.pts2d[i].y;
              avgLum += f.vLums[i];
            }
            cx2 /= f.pts2d.length;
            cy2 /= f.pts2d.length;
            avgLum /= f.pts2d.length;

            let gx = 0;
            let gy = 0;
            for (let i = 0; i < f.pts2d.length; i++) {
              gx += (f.pts2d[i].x - cx2) * (f.vLums[i] - avgLum);
              gy += (f.pts2d[i].y - cy2) * (f.vLums[i] - avgLum);
            }
            const gLen = Math.hypot(gx, gy);
            if (typeof ctx.createLinearGradient === 'function' && gLen > 1e-4) {
              const ux = gx / gLen;
              const uy = gy / gLen;
              let minProj = Infinity;
              let maxProj = -Infinity;
              let minLum = avgLum;
              let maxLum = avgLum;
              for (let i = 0; i < f.pts2d.length; i++) {
                const proj = (f.pts2d[i].x - cx2) * ux + (f.pts2d[i].y - cy2) * uy;
                if (proj < minProj) {
                  minProj = proj;
                  minLum = f.vLums[i];
                }
                if (proj > maxProj) {
                  maxProj = proj;
                  maxLum = f.vLums[i];
                }
              }
              if (maxProj - minProj > 1e-3) {
                const grad = ctx.createLinearGradient(
                  cx2 + ux * minProj,
                  cy2 + uy * minProj,
                  cx2 + ux * maxProj,
                  cy2 + uy * maxProj,
                );
                const l0 = Math.round(clamp(minLum, 10, 62));
                const l1 = Math.round(clamp(maxLum, 10, 62));
                grad.addColorStop(0, `rgb(${l0}, ${l0}, ${l0 + 4})`);
                grad.addColorStop(1, `rgb(${l1}, ${l1}, ${l1 + 4})`);
                ctx.fillStyle = grad;
              } else {
                const lum = Math.round(clamp(avgLum, 10, 62));
                ctx.fillStyle = `rgb(${lum}, ${lum}, ${lum + 4})`;
              }
            } else {
              const lum = Math.round(clamp(avgLum, 10, 62));
              ctx.fillStyle = `rgb(${lum}, ${lum}, ${lum + 4})`;
            }
          } else {
            const lum = Math.round(13 + clamp((f.ndotl + 1) * 0.5, 0, 1) * 14);
            ctx.fillStyle = `rgb(${lum}, ${lum}, ${lum + 4})`;
          }
          ctx.fill();
        }

        if (this.strokeWidth > 0 || isWireframe) {
          ctx.strokeStyle = f.ndotl >= -0.05 ? this.stroke : this.rimColor;
          ctx.lineWidth = isWireframe ? Math.max(1, this.strokeWidth) : this.strokeWidth;
          ctx.stroke();
        }
      }
    }

    const conic = this.getConicSection();
    if (conic) {
      if (this.showSlicePlane && conic.planeCorners.length === 4) {
        const planeProj = conic.planeCorners.map((p) => this.project(p.x, p.y, p.z));
        ctx.beginPath();
        ctx.moveTo(planeProj[0].x, planeProj[0].y);
        for (let i = 1; i < planeProj.length; i++) {
          ctx.lineTo(planeProj[i].x, planeProj[i].y);
        }
        ctx.closePath();
        ctx.fillStyle = this.sliceFill;
        ctx.fill();
        if (this.sliceWidth > 0) {
          ctx.strokeStyle = parseHexToRgba(this.sliceColor, 0.55);
          ctx.lineWidth = Math.max(1, this.sliceWidth * 0.65);
          ctx.stroke();
        }
      }

      if (conic.kind === 'degenerate-point' && conic.branches[0]?.[0]) {
        const dp = this.project(
          conic.branches[0][0].x,
          conic.branches[0][0].y,
          conic.branches[0][0].z,
        );
        ctx.fillStyle = this.sliceCurveColor;
        this._drawDot(ctx, dp.x, dp.y, Math.max(3, this.sliceCurveWidth * 1.4));
      } else {
        for (const branch of conic.branches) {
          if (branch.length < 2) continue;
          const bProj = branch.map((p) => this.project(p.x, p.y, p.z));
          ctx.beginPath();
          ctx.moveTo(bProj[0].x, bProj[0].y);
          for (let i = 1; i < bProj.length; i++) {
            ctx.lineTo(bProj[i].x, bProj[i].y);
          }
          if (conic.closed) {
            ctx.closePath();
            if (!this.showSlicePlane && this.sliceFill) {
              ctx.fillStyle = this.sliceFill;
              ctx.fill();
            }
          }
          if (this.sliceCurveWidth > 0) {
            ctx.strokeStyle = this.sliceCurveColor;
            ctx.lineWidth = this.sliceCurveWidth;
            ctx.stroke();
          }
        }
      }
    } else if (hasMesh) {
      const slicePts = this._computeSlicePolygon(mesh);
      if (slicePts && slicePts.length >= 3) {
        const sliceProj = slicePts.map((p) => this.project(p.x, p.y, p.z));
        ctx.beginPath();
        ctx.moveTo(sliceProj[0].x, sliceProj[0].y);
        for (let i = 1; i < sliceProj.length; i++) {
          ctx.lineTo(sliceProj[i].x, sliceProj[i].y);
        }
        ctx.closePath();
        ctx.fillStyle = this.sliceFill;
        ctx.fill();
        if (this.sliceWidth > 0) {
          ctx.strokeStyle = this.sliceColor;
          ctx.lineWidth = this.sliceWidth;
          ctx.stroke();
        }
      }
    }

    if (hasSlicePlanes) {
      const spList = this._computeSlicePlanesData(mesh);
      for (const spData of spList) {
        const sp = spData.spec;
        if (sp.showSlicePlane && spData.planeCorners.length === 4) {
          const planeProj = spData.planeCorners.map((p) => this.project(p.x, p.y, p.z));
          ctx.beginPath();
          ctx.moveTo(planeProj[0].x, planeProj[0].y);
          for (let i = 1; i < planeProj.length; i++) {
            ctx.lineTo(planeProj[i].x, planeProj[i].y);
          }
          ctx.closePath();
          ctx.fillStyle = sp.sliceFill;
          ctx.fill();
          if (sp.sliceWidth > 0) {
            ctx.strokeStyle = parseHexToRgba(sp.sliceColor, 0.55);
            ctx.lineWidth = Math.max(1, sp.sliceWidth * 0.65);
            ctx.stroke();
          }
        }

        if (spData.kind === 'degenerate-point' && spData.branches[0]?.[0]) {
          const dp = this.project(
            spData.branches[0][0].x,
            spData.branches[0][0].y,
            spData.branches[0][0].z,
          );
          ctx.fillStyle = sp.sliceCurveColor;
          this._drawDot(ctx, dp.x, dp.y, Math.max(3, sp.sliceCurveWidth * 1.4));
        } else {
          for (const branch of spData.branches) {
            if (branch.length < 2) continue;
            const bProj = branch.map((p) => this.project(p.x, p.y, p.z));
            ctx.beginPath();
            ctx.moveTo(bProj[0].x, bProj[0].y);
            for (let i = 1; i < bProj.length; i++) {
              ctx.lineTo(bProj[i].x, bProj[i].y);
            }
            if (spData.closed) {
              ctx.closePath();
              if (!sp.showSlicePlane && sp.sliceFill) {
                ctx.fillStyle = sp.sliceFill;
                ctx.fill();
              }
            }
            if (sp.sliceCurveWidth > 0) {
              ctx.strokeStyle = sp.sliceCurveColor;
              ctx.lineWidth = sp.sliceCurveWidth;
              ctx.stroke();
            }
          }
        }
      }
    }

    if (hasIntersections) {
      const ixList = this.getIntersections();
      for (const ix of ixList) {
        if (ix.strokeWidth <= 0) continue;
        for (let bIdx = 0; bIdx < ix.projectedBranches.length; bIdx++) {
          const br = ix.projectedBranches[bIdx];
          const br3d = ix.branches[bIdx];
          if (br.length === 1) {
            ctx.fillStyle = ix.color;
            this._drawDot(ctx, br[0].x, br[0].y, Math.max(3, ix.strokeWidth * 1.3));
            continue;
          }
          if (br.length < 2) continue;

          const segOccluded = new Array(br.length - 1);
          for (let k = 0; k < br.length - 1; k++) {
            if (!ix.depthOcclude || !hasMesh) {
              segOccluded[k] = false;
            } else if (br[k].occluded === br[k + 1].occluded && br.length > 16) {
              segOccluded[k] = Boolean(br[k].occluded);
            } else if (br3d && br3d[k] && br3d[k + 1]) {
              const mid3d = {
                x: (br3d[k].x + br3d[k + 1].x) * 0.5,
                y: (br3d[k].y + br3d[k + 1].y) * 0.5,
                z: (br3d[k].z + br3d[k + 1].z) * 0.5,
              };
              segOccluded[k] = this._isPointOccludedByMesh(mid3d, rotated, mesh, projected);
            } else {
              segOccluded[k] = Boolean(br[k].occluded && br[k + 1].occluded);
            }
          }

          // Group consecutive segments by occlusion state
          let segStart = 0;
          while (segStart < br.length - 1) {
            const occ = segOccluded[segStart];
            let segEnd = segStart + 1;
            while (segEnd < br.length - 1 && segOccluded[segEnd] === occ) {
              segEnd++;
            }

            ctx.save();
            ctx.beginPath();
            ctx.moveTo(br[segStart].x, br[segStart].y);
            for (let k = segStart + 1; k <= segEnd; k++) {
              ctx.lineTo(br[k].x, br[k].y);
            }
            if (occ && ix.depthOcclude) {
              if (typeof ctx.setLineDash === 'function') ctx.setLineDash(ix.hiddenDash);
              ctx.strokeStyle = parseHexToRgba(ix.hiddenColor, ix.hiddenOpacity);
              ctx.lineWidth = Math.max(1, ix.strokeWidth * 0.85);
            } else {
              if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);
              ctx.strokeStyle = ix.color;
              ctx.lineWidth = ix.strokeWidth;
            }
            ctx.stroke();
            ctx.restore();
            segStart = segEnd;
          }
        }
      }
    }

    if (resolvedVectors.length > 0) {
      const projectedVecs = resolvedVectors.map((vec) => {
        const p0 = this.project(vec.from.x, vec.from.y, vec.from.z);
        const p1 = this.project(vec.to.x, vec.to.y, vec.to.z);
        return { vec, p0, p1, cz: (p0.z + p1.z) * 0.5 };
      });
      projectedVecs.sort((a, b) => a.cz - b.cz);

      const safeFont = resolveFontFamily(this.fontFamily);
      this.fontFamily = safeFont;

      for (const { vec, p0, p1 } of projectedVecs) {
        const dx = p1.x - p0.x;
        const dy = p1.y - p0.y;
        const len2d = Math.hypot(dx, dy);

        ctx.strokeStyle = vec.color;
        ctx.fillStyle = vec.color;
        ctx.lineWidth = vec.strokeWidth;

        if (len2d < 1e-9) {
          this._drawDot(ctx, p0.x, p0.y, Math.max(2.5, vec.strokeWidth));
        } else {
          const ang = Math.atan2(dy, dx);
          const headLen = Math.min(vec.headSize, len2d * 0.45);
          const trim = headLen > 0.5 ? headLen * Math.cos(vec.headAngle) * 0.55 : 0;
          const sx = p1.x - trim * Math.cos(ang);
          const sy = p1.y - trim * Math.sin(ang);

          if (vec.strokeWidth > 0) {
            ctx.beginPath();
            ctx.moveTo(p0.x, p0.y);
            ctx.lineTo(sx, sy);
            ctx.stroke();
          }

          if (headLen > 0.5) {
            const a1 = ang - vec.headAngle;
            const a2 = ang + vec.headAngle;
            ctx.beginPath();
            ctx.moveTo(p1.x, p1.y);
            ctx.lineTo(p1.x - headLen * Math.cos(a1), p1.y - headLen * Math.sin(a1));
            ctx.lineTo(p1.x - headLen * Math.cos(a2), p1.y - headLen * Math.sin(a2));
            ctx.closePath();
            ctx.fill();
          }
        }

        if (vec.showSpinArc) {
          const arc3d = buildSpinArcPoints3D(vec);
          if (arc3d && arc3d.length >= 2) {
            const arcProj = arc3d.map((ap) => this.project(ap.x, ap.y, ap.z));
            ctx.beginPath();
            ctx.moveTo(arcProj[0].x, arcProj[0].y);
            for (let i = 1; i < arcProj.length; i++) {
              ctx.lineTo(arcProj[i].x, arcProj[i].y);
            }
            ctx.lineWidth = Math.max(1.4, vec.strokeWidth * 0.78);
            ctx.strokeStyle = vec.color;
            ctx.stroke();

            const last = arcProj[arcProj.length - 1];
            const prev = arcProj[arcProj.length - 2];
            const tdx = last.x - prev.x;
            const tdy = last.y - prev.y;
            if (Math.hypot(tdx, tdy) >= 1e-9) {
              const tang = Math.atan2(tdy, tdx);
              const arcHead = Math.min(vec.headSize * 0.7, 9);
              ctx.beginPath();
              ctx.moveTo(last.x, last.y);
              ctx.lineTo(last.x - arcHead * Math.cos(tang - vec.headAngle), last.y - arcHead * Math.sin(tang - vec.headAngle));
              ctx.lineTo(last.x - arcHead * Math.cos(tang + vec.headAngle), last.y - arcHead * Math.sin(tang + vec.headAngle));
              ctx.closePath();
              ctx.fillStyle = vec.color;
              ctx.fill();
            }
          }
        }

        if (vec.label && typeof ctx.fillText === 'function') {
          const anchor = this._computeLabelAnchor(p0, p1);
          ctx.font = `${this.fontSize}px ${safeFont}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = vec.labelColor;
          ctx.fillText(normalizeNfc(vec.label), anchor.x, anchor.y);
        }
      }
    }

    ctx.restore();
  }
}

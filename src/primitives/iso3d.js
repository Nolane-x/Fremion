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

function normZero(v) {
  return v === 0 ? 0 : v;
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

function parseHexToRgba(color, alpha) {
  if (typeof color !== 'string') return `rgba(96, 165, 250, ${alpha})`;
  const s = color.trim();
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
        return `rgba(${r}, ${g}, ${b}, ${alpha})`;
      }
    } else if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
        return `rgba(${r}, ${g}, ${b}, ${alpha})`;
      }
    }
  }
  return color;
}

function normalizeVec3(x, y, z) {
  const len = Math.hypot(x, y, z);
  if (len < 1e-12) return { x: 0, y: 1, z: 0 };
  return { x: x / len, y: y / len, z: z / len };
}

function cross3(ax, ay, az, bx, by, bz) {
  return {
    x: ay * bz - az * by,
    y: az * bx - ax * bz,
    z: ax * by - ay * bx,
  };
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

    this.shape = String(opts.shape ?? 'cube').toLowerCase();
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

    const hasExplicitSlice = Boolean(
      opts.showSlice
      || opts.sliceColor !== undefined
      || opts.accentColor !== undefined
      || opts.sliceY !== undefined
      || opts.sliceZ !== undefined
    );
    this.showSlice = opts.showSlice ?? hasExplicitSlice;
    this.sliceColor = opts.sliceColor ?? opts.accentColor ?? PALETTE.accentSlate;
    this.sliceFill = opts.sliceFill ?? parseHexToRgba(this.sliceColor, 0.22);
    this.sliceWidth = toNonNeg(opts.sliceWidth, 2.2);
    this.sliceY = toFinite(opts.sliceY ?? opts.sliceZ, 0);
    this.sliceTilt = toFinite(opts.sliceTilt, 0);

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
  }

  _rotatePoint(x, y, z) {
    const cy = Math.cos(this.yaw);
    const sy = Math.sin(this.yaw);
    const cp = Math.cos(this.pitch);
    const sp = Math.sin(this.pitch);
    const cr = Math.cos(this.roll);
    const sr = Math.sin(this.roll);

    // R_y(yaw)
    const x1 = x * cy + z * sy;
    const y1 = y;
    const z1 = -x * sy + z * cy;

    // R_x(pitch)
    const x2 = x1;
    const y2 = y1 * cp - z1 * sp;
    const z2 = y1 * sp + z1 * cp;

    // R_z(roll)
    const rx = x2 * cr - y2 * sr;
    const ry = x2 * sr + y2 * cr;
    const rz = z2;

    return { rx, ry, rz };
  }

  project(x, y, z) {
    const { rx, ry, rz } = this._rotatePoint(
      toFinite(x, 0),
      toFinite(y, 0),
      toFinite(z, 0),
    );
    if (this.perspective > 0) {
      const denom = Math.max(1e-3, this.perspective - rz);
      const scale = this.perspective / denom;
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

    const w = this.width;
    const h = this.height;
    const d = this.depth;
    if (w <= 0 && h <= 0 && d <= 0) {
      return { vertices: [], faces: [], closed: true };
    }

    switch (this.shape) {
      case 'cone':
        return buildConeMesh(w, h, d, this.segments);
      case 'cylinder':
        return buildCylinderMesh(w, h, d, this.segments);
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
    const ref = Math.abs(ny) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
    const uRaw = cross3(ref.x, ref.y, ref.z, nx, ny, nz);
    const u = normalizeVec3(uRaw.x, uRaw.y, uRaw.z);
    const vRaw = cross3(nx, ny, nz, u.x, u.y, u.z);
    const v = normalizeVec3(vRaw.x, vRaw.y, vRaw.z);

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

  getLocalBounds() {
    const mesh = this._getMesh();
    if (mesh.vertices.length === 0) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const v of mesh.vertices) {
      const p = this.project(v.x, v.y, v.z);
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }

    const slicePts = this._computeSlicePolygon(mesh);
    if (slicePts) {
      for (const v of slicePts) {
        const p = this.project(v.x, v.y, v.z);
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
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

  draw(ctx) {
    const mesh = this._getMesh();
    if (mesh.vertices.length === 0 || mesh.faces.length === 0) return;

    const rotated = new Array(mesh.vertices.length);
    const projected = new Array(mesh.vertices.length);
    for (let i = 0; i < mesh.vertices.length; i++) {
      const v = mesh.vertices[i];
      rotated[i] = this._rotatePoint(v.x, v.y, v.z);
      projected[i] = this.project(v.x, v.y, v.z);
    }

    const light = normalizeVec3(-0.5, 0.7, 0.6);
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
      for (let i = 0; i < face.length; i++) {
        const idx = face[i];
        cz += rotated[idx].rz;
        pts2d[i] = projected[idx];
      }
      cz /= face.length;

      const effectiveNz = mesh.closed ? nz : Math.abs(nz);
      const ndotl = clamp(
        (nx * light.x + ny * light.y + (mesh.closed ? nz : effectiveNz) * light.z),
        -1,
        1,
      );

      renderFaces.push({ pts2d, cz, ndotl });
    }

    // Painter's depth sort (back-to-front: smallest z first)
    renderFaces.sort((a, b) => a.cz - b.cz);

    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    for (const f of renderFaces) {
      ctx.beginPath();
      ctx.moveTo(f.pts2d[0].x, f.pts2d[0].y);
      for (let i = 1; i < f.pts2d.length; i++) {
        ctx.lineTo(f.pts2d[i].x, f.pts2d[i].y);
      }
      ctx.closePath();

      if (this.fill) {
        ctx.fillStyle = this.fill;
      } else {
        const lum = Math.round(13 + clamp((f.ndotl + 1) * 0.5, 0, 1) * 14);
        ctx.fillStyle = `rgb(${lum}, ${lum}, ${lum + 4})`;
      }
      ctx.fill();

      if (this.strokeWidth > 0) {
        ctx.strokeStyle = f.ndotl >= -0.05 ? this.stroke : this.rimColor;
        ctx.lineWidth = this.strokeWidth;
        ctx.stroke();
      }
    }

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

    ctx.restore();
  }
}

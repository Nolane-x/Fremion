/**
 * Pure Canvas2D 3D Surfaces, RK4 Curves & Platonic/Archimedean Polyhedra (W8-M3 / ADR-033)
 *
 * - ParametricSurface3D + SURFACE_PRESETS (saddle, paraboloid, torus, mobius, sphere, wave)
 * - integrateOde3DRK4 + ParametricCurve3D + CURVE_3D_PRESETS (lorenzAttractor, helix, trefoilKnot)
 * - Polyhedron3D + POLYHEDRON_PRESETS (tetrahedron, cube/hexahedron, octahedron, dodecahedron,
 *   icosahedron, truncatedIcosahedron) + computePolyhedronTopology
 * - 100% browser-safe pure JS ESM, integer-frame deterministic, zero WebGL/Three.js.
 */

import { PALETTE } from '../core/palette.js';
import { clamp, lerp } from '../core/easing.js';
import {
  normalizeVec3,
  vec3Add,
  vec3Sub,
  vec3Scale,
  vec3Dot,
  vec3Cross,
  vec3Length,
  vec3Normalize,
  parseCssColor3D,
  shadeColor3D,
} from './camera-3d.js';

const VALID_SHADINGS = new Set(['shaded', 'wireframe', 'checkerboard']);
const VALID_COLOR_MODES = new Set(['height', 'solid', 'monochrome']);

function normZero(v) {
  return Object.is(v, -0) || v === 0 ? 0 : v;
}

function assertFinite(val, label) {
  if (typeof val !== 'number') {
    throw new TypeError(`${label} must be a number, got ${val === null ? 'null' : typeof val}`);
  }
  if (!Number.isFinite(val)) {
    throw new RangeError(`${label} must be a finite number, got ${val}`);
  }
  return normZero(val);
}

function assertPositiveFinite(val, label) {
  const n = assertFinite(val, label);
  if (n <= 0) {
    throw new RangeError(`${label} must be > 0, got ${val}`);
  }
  return n;
}

function assertIntAtLeast(val, min, label) {
  if (typeof val !== 'number' || !Number.isInteger(val) || val < min) {
    throw new RangeError(`${label} must be an integer >= ${min}, got ${val}`);
  }
  return val;
}

function normalizeRange2(range, label) {
  if (!Array.isArray(range) || range.length < 2) {
    throw new TypeError(`${label} must be a [min, max] array`);
  }
  const lo = assertFinite(range[0], `${label}[0]`);
  const hi = assertFinite(range[1], `${label}[1]`);
  const span = hi - lo;
  if (!Number.isFinite(span) || span <= 0) {
    throw new RangeError(`${label} must satisfy max > min with finite span, got [${lo}, ${hi}]`);
  }
  return [lo, hi];
}

function isFinitePoint3(pt) {
  if (Array.isArray(pt) && pt.length === 3) {
    return (
      typeof pt[0] === 'number' && Number.isFinite(pt[0])
      && typeof pt[1] === 'number' && Number.isFinite(pt[1])
      && typeof pt[2] === 'number' && Number.isFinite(pt[2])
    );
  }
  if (pt && typeof pt === 'object') {
    return (
      typeof pt.x === 'number' && Number.isFinite(pt.x)
      && typeof pt.y === 'number' && Number.isFinite(pt.y)
      && typeof pt.z === 'number' && Number.isFinite(pt.z)
    );
  }
  return false;
}

function extractPoint3(pt) {
  if (Array.isArray(pt)) {
    return [normZero(pt[0]), normZero(pt[1]), normZero(pt[2])];
  }
  return [normZero(pt.x), normZero(pt.y), normZero(pt.z)];
}

function blendRgb3D(c0, c1, t) {
  const u = clamp(t, 0, 1);
  return {
    r: lerp(c0.r, c1.r, u),
    g: lerp(c0.g, c1.g, u),
    b: lerp(c0.b, c1.b, u),
    a: lerp(c0.a, c1.a, u),
  };
}

// ============================================================================
// 1. SURFACE_PRESETS & ParametricSurface3D
// ============================================================================

export const SURFACE_PRESETS = Object.freeze({
  saddle: Object.freeze({
    fn: (u, v) => [u, v, 0.35 * (u * u - v * v)],
    uRange: Object.freeze([-2, 2]),
    vRange: Object.freeze([-2, 2]),
  }),
  paraboloid: Object.freeze({
    fn: (u, v) => [u, v, 0.32 * (u * u + v * v) - 1.2],
    uRange: Object.freeze([-2, 2]),
    vRange: Object.freeze([-2, 2]),
  }),
  torus: Object.freeze({
    fn: (u, v) => {
      const R = 1.6;
      const r = 0.58;
      const cosV = Math.cos(v);
      return [
        (R + r * cosV) * Math.cos(u),
        (R + r * cosV) * Math.sin(u),
        r * Math.sin(v),
      ];
    },
    uRange: Object.freeze([0, Math.PI * 2]),
    vRange: Object.freeze([0, Math.PI * 2]),
  }),
  mobius: Object.freeze({
    fn: (u, v) => {
      const R = 1.5;
      const halfU = u * 0.5;
      const rad = R + v * Math.cos(halfU);
      return [
        rad * Math.cos(u),
        rad * Math.sin(u),
        v * Math.sin(halfU),
      ];
    },
    uRange: Object.freeze([0, Math.PI * 2]),
    vRange: Object.freeze([-0.55, 0.55]),
  }),
  sphere: Object.freeze({
    fn: (u, v) => {
      const R = 1.75;
      const sinV = Math.sin(v);
      return [
        R * sinV * Math.cos(u),
        R * sinV * Math.sin(u),
        R * Math.cos(v),
      ];
    },
    uRange: Object.freeze([0, Math.PI * 2]),
    vRange: Object.freeze([0.02, Math.PI - 0.02]),
  }),
  wave: Object.freeze({
    fn: (u, v) => [u, v, 0.75 * Math.sin(u * 1.4) * Math.cos(v * 1.4)],
    uRange: Object.freeze([-2.4, 2.4]),
    vRange: Object.freeze([-2.4, 2.4]),
  }),
});

export class ParametricSurface3D {
  constructor(opts = {}) {
    const o = opts && typeof opts === 'object' ? opts : {};

    let resolvedFn = null;
    let defaultURange = [-2, 2];
    let defaultVRange = [-2, 2];

    if (typeof o.fn === 'function') {
      resolvedFn = o.fn;
    } else if (typeof o.zFn === 'function') {
      const zFn = o.zFn;
      resolvedFn = (x, y) => [x, y, zFn(x, y)];
    } else if (typeof o.preset === 'string') {
      const spec = SURFACE_PRESETS[o.preset];
      if (!spec) {
        throw new RangeError(
          `Unknown ParametricSurface3D preset "${o.preset}". Valid presets: ${Object.keys(SURFACE_PRESETS).join(', ')}`,
        );
      }
      resolvedFn = spec.fn;
      defaultURange = [...spec.uRange];
      defaultVRange = [...spec.vRange];
    } else {
      throw new TypeError('ParametricSurface3D requires fn(u, v), zFn(x, y), or a valid preset name');
    }

    this.fn = resolvedFn;
    this.preset = typeof o.preset === 'string' ? o.preset : null;
    this.uRange = normalizeRange2(o.uRange ?? defaultURange, 'ParametricSurface3D.uRange');
    this.vRange = normalizeRange2(o.vRange ?? defaultVRange, 'ParametricSurface3D.vRange');
    this.uSegments = assertIntAtLeast(o.uSegments ?? 28, 2, 'ParametricSurface3D.uSegments');
    this.vSegments = assertIntAtLeast(o.vSegments ?? 28, 2, 'ParametricSurface3D.vSegments');
    this.progress = o.progress !== undefined ? assertFinite(o.progress, 'ParametricSurface3D.progress') : 1;

    const shading = o.shading ?? 'shaded';
    if (typeof shading !== 'string' || !VALID_SHADINGS.has(shading)) {
      throw new RangeError(`ParametricSurface3D.shading must be 'shaded', 'wireframe', or 'checkerboard', got ${String(shading)}`);
    }
    this.shading = shading;

    const colorMode = o.colorMode ?? 'height';
    if (typeof colorMode !== 'string' || !VALID_COLOR_MODES.has(colorMode)) {
      throw new RangeError(`ParametricSurface3D.colorMode must be 'height', 'solid', or 'monochrome', got ${String(colorMode)}`);
    }
    this.colorMode = colorMode;

    this.color = o.color ?? PALETTE.accentSlate;
    this.lowColor = o.lowColor ?? PALETTE.accentSlate;
    this.midColor = o.midColor ?? PALETTE.inkMuted;
    this.highColor = o.highColor ?? PALETTE.accentAmber;
    this.fillOpacity = o.fillOpacity !== undefined
      ? clamp(assertFinite(o.fillOpacity, 'ParametricSurface3D.fillOpacity'), 0, 1)
      : 0.78;
    this.showWireframe = o.showWireframe !== undefined ? Boolean(o.showWireframe) : true;
    this.wireframeColor = o.wireframeColor ?? 'rgba(245, 245, 247, 0.22)';
    this.wireframeWidth = o.wireframeWidth !== undefined
      ? Math.max(0, assertFinite(o.wireframeWidth, 'ParametricSurface3D.wireframeWidth'))
      : 0.75;
    this.visible = o.visible !== false;
    this.opacity = o.opacity !== undefined ? clamp(assertFinite(o.opacity, 'ParametricSurface3D.opacity'), 0, 1) : 1;
    this.layerBias = o.layerBias !== undefined ? assertFinite(o.layerBias, 'ParametricSurface3D.layerBias') : 0;

    this._gridCache = null;
    this._cacheKey = '';
    this._initialState = null;
  }

  invalidateCache() {
    this._gridCache = null;
    this._cacheKey = '';
    return this;
  }

  _ensureGridCache() {
    const key = `${this.uRange[0]}:${this.uRange[1]}:${this.vRange[0]}:${this.vRange[1]}:${this.uSegments}:${this.vSegments}`;
    if (this._gridCache && this._cacheKey === key) {
      return this._gridCache;
    }

    const nu = this.uSegments;
    const nv = this.vSegments;
    const stride = nv + 1;
    const total = (nu + 1) * stride;
    const pts = new Array(total);
    let zMin = Infinity;
    let zMax = -Infinity;

    for (let iu = 0; iu <= nu; iu++) {
      const u = lerp(this.uRange[0], this.uRange[1], iu / nu);
      const rowOffset = iu * stride;
      for (let iv = 0; iv <= nv; iv++) {
        const v = lerp(this.vRange[0], this.vRange[1], iv / nv);
        let raw = null;
        try {
          raw = this.fn(u, v);
        } catch {
          raw = null;
        }
        if (isFinitePoint3(raw)) {
          const p = extractPoint3(raw);
          pts[rowOffset + iv] = p;
          if (p[2] < zMin) zMin = p[2];
          if (p[2] > zMax) zMax = p[2];
        } else {
          pts[rowOffset + iv] = null;
        }
      }
    }

    if (!Number.isFinite(zMin) || !Number.isFinite(zMax)) {
      zMin = 0;
      zMax = 1;
    }
    const zFlat = (zMax - zMin) < 1e-9;
    const zSpan = Math.max(1e-9, zMax - zMin);

    const quads = new Array(nu * nv);
    for (let iu = 0; iu < nu; iu++) {
      const r0 = iu * stride;
      const r1 = (iu + 1) * stride;
      for (let iv = 0; iv < nv; iv++) {
        const i00 = r0 + iv;
        const i10 = r1 + iv;
        const i11 = r1 + iv + 1;
        const i01 = r0 + iv + 1;
        const p00 = pts[i00];
        const p10 = pts[i10];
        const p11 = pts[i11];
        const p01 = pts[i01];
        if (!p00 || !p10 || !p11 || !p01) {
          quads[iu * nv + iv] = null;
          continue;
        }
        // Compute quad face normal via diagonals (robust even if one edge collapses at a pole)
        const d1x = p11[0] - p00[0];
        const d1y = p11[1] - p00[1];
        const d1z = p11[2] - p00[2];
        const d2x = p01[0] - p10[0];
        const d2y = p01[1] - p10[1];
        const d2z = p01[2] - p10[2];
        let nx = d1y * d2z - d1z * d2y;
        let ny = d1z * d2x - d1x * d2z;
        let nz = d1x * d2y - d1y * d2x;
        const nLen = Math.hypot(nx, ny, nz);
        if (nLen > 1e-12) {
          nx /= nLen;
          ny /= nLen;
          nz /= nLen;
        } else {
          nx = 0;
          ny = 0;
          nz = 1;
        }
        const zAvg = 0.25 * (p00[2] + p10[2] + p11[2] + p01[2]);
        const zh = zFlat ? 0.5 : clamp((zAvg - zMin) / zSpan, 0, 1);
        quads[iu * nv + iv] = {
          i00,
          i10,
          i11,
          i01,
          normal: [nx, ny, nz],
          zh,
          checker: (iu + iv) & 1,
        };
      }
    }

    this._gridCache = { nu, nv, stride, pts, quads, zMin, zMax };
    this._cacheKey = key;
    return this._gridCache;
  }

  _resolveQuadBaseRgb(zh, checker, parsedColors) {
    let base;
    if (this.colorMode === 'monochrome') {
      base = blendRgb3D(parsedColors.monoLow, parsedColors.monoHigh, zh);
    } else if (this.colorMode === 'solid') {
      base = { ...parsedColors.solid };
    } else {
      base = zh <= 0.5
        ? blendRgb3D(parsedColors.low, parsedColors.mid, zh * 2)
        : blendRgb3D(parsedColors.mid, parsedColors.high, (zh - 0.5) * 2);
    }
    if (this.shading === 'checkerboard') {
      const mult = checker === 0 ? 1.08 : 0.72;
      base = {
        r: clamp(base.r * mult, 0, 255),
        g: clamp(base.g * mult, 0, 255),
        b: clamp(base.b * mult, 0, 255),
        a: base.a,
      };
    }
    return base;
  }

  collectDrawItems(renderCtx, out) {
    const prog = clamp(this.progress, 0, 1);
    if (prog <= 1e-6) return;

    const { camera, basis, lightDir, ambientLight, specularStrength } = renderCtx;
    const grid = this._ensureGridCache();
    const { nu, nv, stride, pts, quads } = grid;

    // Project all cached 3D vertices once per frame
    const total = pts.length;
    const proj = new Array(total);
    for (let i = 0; i < total; i++) {
      const p = pts[i];
      if (!p) {
        proj[i] = null;
        continue;
      }
      const pr = camera.project(p, renderCtx.t, basis);
      proj[i] = pr.visible ? pr : null;
    }

    const activeColsFloat = nu * prog;
    const fullCols = Math.min(nu, Math.ceil(activeColsFloat));
    const isWireOnly = this.shading === 'wireframe';

    const parsedColors = {
      low: parseCssColor3D(this.lowColor),
      mid: parseCssColor3D(this.midColor),
      high: parseCssColor3D(this.highColor),
      solid: parseCssColor3D(this.color),
      monoLow: { r: 0xa1, g: 0xa1, b: 0xaa, a: 1 },
      monoHigh: { r: 0xf5, g: 0xf5, b: 0xf7, a: 1 },
    };

    const wireStroke = isWireOnly
      ? (this.colorMode === 'solid' ? this.color : PALETTE.ink)
      : (this.showWireframe && this.wireframeWidth > 0 ? this.wireframeColor : null);
    const wireW = isWireOnly ? Math.max(1, this.wireframeWidth) : this.wireframeWidth;
    const camDir = basis.camDir;

    for (let iu = 0; iu < fullCols; iu++) {
      const colFrac = iu < Math.floor(activeColsFloat) ? 1 : clamp(activeColsFloat - iu, 0, 1);
      if (colFrac <= 1e-6) continue;
      for (let iv = 0; iv < nv; iv++) {
        const q = quads[iu * nv + iv];
        if (!q) continue;
        const p00 = proj[q.i00];
        const p10 = proj[q.i10];
        const p11 = proj[q.i11];
        const p01 = proj[q.i01];
        if (!p00 || !p10 || !p11 || !p01) continue;

        let q10 = p10;
        let q11 = p11;
        if (colFrac < 0.999) {
          q10 = {
            x: lerp(p00.x, p10.x, colFrac),
            y: lerp(p00.y, p10.y, colFrac),
            depth: lerp(p00.depth, p10.depth, colFrac),
          };
          q11 = {
            x: lerp(p01.x, p11.x, colFrac),
            y: lerp(p01.y, p11.y, colFrac),
            depth: lerp(p01.depth, p11.depth, colFrac),
          };
        }

        const depth = 0.25 * (p00.depth + q10.depth + q11.depth + p01.depth);
        let fill = null;
        if (!isWireOnly && this.fillOpacity > 0.001) {
          const baseRgb = this._resolveQuadBaseRgb(q.zh, q.checker, parsedColors);
          fill = shadeColor3D(
            baseRgb,
            q.normal,
            camDir,
            lightDir,
            ambientLight,
            specularStrength,
            this.fillOpacity,
          );
        }

        out.push({
          kind: 'face',
          pts: [p00, q10, q11, p01],
          depth,
          layerBias: this.layerBias,
          fill,
          stroke: wireStroke,
          strokeWidth: wireStroke ? wireW : 0,
          opacity: this.opacity,
        });
      }
    }
  }

  snapshotState() {
    return {
      uRange: [...this.uRange],
      vRange: [...this.vRange],
      uSegments: this.uSegments,
      vSegments: this.vSegments,
      progress: this.progress,
      shading: this.shading,
      colorMode: this.colorMode,
      color: this.color,
      lowColor: this.lowColor,
      midColor: this.midColor,
      highColor: this.highColor,
      fillOpacity: this.fillOpacity,
      showWireframe: this.showWireframe,
      wireframeColor: this.wireframeColor,
      wireframeWidth: this.wireframeWidth,
      visible: this.visible,
      opacity: this.opacity,
      layerBias: this.layerBias,
    };
  }

  restoreSnapshot(snap) {
    if (!snap) return this;
    this.uRange = [...snap.uRange];
    this.vRange = [...snap.vRange];
    this.uSegments = snap.uSegments;
    this.vSegments = snap.vSegments;
    this.progress = snap.progress;
    this.shading = snap.shading;
    this.colorMode = snap.colorMode;
    this.color = snap.color;
    this.lowColor = snap.lowColor;
    this.midColor = snap.midColor;
    this.highColor = snap.highColor;
    this.fillOpacity = snap.fillOpacity;
    this.showWireframe = snap.showWireframe;
    this.wireframeColor = snap.wireframeColor;
    this.wireframeWidth = snap.wireframeWidth;
    this.visible = snap.visible;
    this.opacity = snap.opacity;
    this.layerBias = snap.layerBias;
    return this;
  }

  captureInitialState() {
    this._initialState = this.snapshotState();
    return this;
  }

  resetToInitialState() {
    if (this._initialState) this.restoreSnapshot(this._initialState);
    return this;
  }
}

// ============================================================================
// 2. integrateOde3DRK4, CURVE_3D_PRESETS & ParametricCurve3D
// ============================================================================

/**
 * Deterministic 4th-order Runge-Kutta 3D ODE trajectory solver with overflow/NaN guard.
 */
export function integrateOde3DRK4(rhsFn, y0, opts = {}) {
  if (typeof rhsFn !== 'function') {
    throw new TypeError('integrateOde3DRK4 requires a derivative function rhsFn(y)');
  }
  let y = normalizeVec3(y0, 'integrateOde3DRK4.y0');
  const o = opts && typeof opts === 'object' ? opts : {};
  const steps = assertIntAtLeast(o.steps ?? 1500, 1, 'integrateOde3DRK4.steps');
  const dt = assertPositiveFinite(o.dt ?? 0.008, 'integrateOde3DRK4.dt');
  const burnIn = assertIntAtLeast(o.burnIn ?? 0, 0, 'integrateOde3DRK4.burnIn');
  const maxRadius = assertPositiveFinite(o.maxRadius ?? 1e6, 'integrateOde3DRK4.maxRadius');

  const safeRhs = (state) => {
    let d;
    try {
      d = rhsFn(state);
    } catch {
      return null;
    }
    if (!isFinitePoint3(d)) return null;
    return extractPoint3(d);
  };

  const stepRK4 = (state) => {
    const k1 = safeRhs(state);
    if (!k1) return null;

    const s2 = [
      state[0] + 0.5 * dt * k1[0],
      state[1] + 0.5 * dt * k1[1],
      state[2] + 0.5 * dt * k1[2],
    ];
    const k2 = safeRhs(s2);
    if (!k2) return null;

    const s3 = [
      state[0] + 0.5 * dt * k2[0],
      state[1] + 0.5 * dt * k2[1],
      state[2] + 0.5 * dt * k2[2],
    ];
    const k3 = safeRhs(s3);
    if (!k3) return null;

    const s4 = [
      state[0] + dt * k3[0],
      state[1] + dt * k3[1],
      state[2] + dt * k3[2],
    ];
    const k4 = safeRhs(s4);
    if (!k4) return null;

    const nx = state[0] + (dt / 6) * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]);
    const ny = state[1] + (dt / 6) * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1]);
    const nz = state[2] + (dt / 6) * (k1[2] + 2 * k2[2] + 2 * k3[2] + k4[2]);
    if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz)) {
      return null;
    }
    if (Math.hypot(nx, ny, nz) > maxRadius) {
      return null;
    }
    return [normZero(nx), normZero(ny), normZero(nz)];
  };

  if (Math.hypot(y[0], y[1], y[2]) > maxRadius) {
    return [];
  }

  for (let i = 0; i < burnIn; i++) {
    const next = stepRK4(y);
    if (!next) return [];
    y = next;
  }

  if (Math.hypot(y[0], y[1], y[2]) > maxRadius) {
    return [];
  }

  const points = [y];
  for (let i = 0; i < steps; i++) {
    const next = stepRK4(y);
    if (!next) break;
    y = next;
    points.push(y);
  }
  return points;
}

function buildLorenzPoints(steps = 1800) {
  const sigma = 10;
  const rho = 28;
  const beta = 8 / 3;
  const raw = integrateOde3DRK4(
    ([x, y, z]) => [sigma * (y - x), x * (rho - z) - y, x * y - beta * z],
    [1, 1, 1],
    { steps, dt: 0.01, burnIn: 1200 },
  );
  return raw.map(([x, y, z]) => [
    normZero(x * 0.095),
    normZero(y * 0.095),
    normZero((z - 25) * 0.095),
  ]);
}

export const CURVE_3D_PRESETS = Object.freeze({
  lorenzAttractor: Object.freeze({
    buildPoints: (samples = 1800) => buildLorenzPoints(Math.max(100, samples)),
    samples: 1800,
    tRange: Object.freeze([0, 1]),
  }),
  helix: Object.freeze({
    fn: (t) => [
      1.35 * Math.cos(t),
      1.35 * Math.sin(t),
      (t / (Math.PI * 2) - 1.5) * 1.05,
    ],
    tRange: Object.freeze([0, Math.PI * 6]),
    samples: 240,
  }),
  trefoilKnot: Object.freeze({
    fn: (t) => [
      0.72 * (Math.sin(t) + 2 * Math.sin(2 * t)),
      0.72 * (Math.cos(t) - 2 * Math.cos(2 * t)),
      -0.72 * Math.sin(3 * t),
    ],
    tRange: Object.freeze([0, Math.PI * 2]),
    samples: 240,
  }),
});

export class ParametricCurve3D {
  constructor(opts = {}) {
    const o = opts && typeof opts === 'object' ? opts : {};

    this.fn = null;
    this.points = null;
    this.preset = null;
    let defaultTRange = [0, 1];
    let defaultSamples = 240;

    if (Array.isArray(o.points)) {
      if (o.points.length < 2) {
        throw new RangeError(`ParametricCurve3D.points must have at least 2 points, got ${o.points.length}`);
      }
      this.points = o.points.map((pt, idx) => (
        pt === null ? null : normalizeVec3(pt, `ParametricCurve3D.points[${idx}]`)
      ));
    } else if (typeof o.fn === 'function') {
      this.fn = o.fn;
    } else if (typeof o.preset === 'string') {
      const spec = CURVE_3D_PRESETS[o.preset];
      if (!spec) {
        throw new RangeError(
          `Unknown ParametricCurve3D preset "${o.preset}". Valid presets: ${Object.keys(CURVE_3D_PRESETS).join(', ')}`,
        );
      }
      this.preset = o.preset;
      defaultTRange = [...spec.tRange];
      defaultSamples = spec.samples;
      if (typeof spec.fn === 'function') {
        this.fn = spec.fn;
      } else if (typeof spec.buildPoints === 'function') {
        const n = o.samples !== undefined ? assertIntAtLeast(o.samples, 2, 'ParametricCurve3D.samples') : defaultSamples;
        this.points = spec.buildPoints(n);
      }
    } else {
      throw new TypeError('ParametricCurve3D requires fn(t), points array, or a valid preset name');
    }

    this.tRange = normalizeRange2(o.tRange ?? defaultTRange, 'ParametricCurve3D.tRange');
    this.samples = assertIntAtLeast(o.samples ?? defaultSamples, 2, 'ParametricCurve3D.samples');
    this.progress = o.progress !== undefined ? assertFinite(o.progress, 'ParametricCurve3D.progress') : 1;
    this.stroke = o.stroke ?? PALETTE.accentAmber;
    this.strokeWidth = o.strokeWidth !== undefined
      ? assertPositiveFinite(o.strokeWidth, 'ParametricCurve3D.strokeWidth')
      : 3;
    this.depthFade = o.depthFade !== undefined ? Boolean(o.depthFade) : true;
    this.visible = o.visible !== false;
    this.opacity = o.opacity !== undefined ? clamp(assertFinite(o.opacity, 'ParametricCurve3D.opacity'), 0, 1) : 1;
    this.layerBias = o.layerBias !== undefined ? assertFinite(o.layerBias, 'ParametricCurve3D.layerBias') : 0.02;

    this._pointsCache = null;
    this._cacheKey = '';
    this._initialState = null;
  }

  getSampledPoints() {
    if (Array.isArray(this.points)) {
      return this.points;
    }
    const key = `${this.tRange[0]}:${this.tRange[1]}:${this.samples}`;
    if (this._pointsCache && this._cacheKey === key) {
      return this._pointsCache;
    }
    const n = this.samples;
    const pts = new Array(n + 1);
    for (let i = 0; i <= n; i++) {
      const t = lerp(this.tRange[0], this.tRange[1], i / n);
      let raw = null;
      try {
        raw = this.fn(t);
      } catch {
        raw = null;
      }
      pts[i] = isFinitePoint3(raw) ? extractPoint3(raw) : null;
    }
    this._pointsCache = pts;
    this._cacheKey = key;
    return pts;
  }

  collectDrawItems(renderCtx, out) {
    const prog = clamp(this.progress, 0, 1);
    if (prog <= 1e-6) return;

    const pts = this.getSampledPoints();
    const totalSegs = pts.length - 1;
    if (totalSegs < 1) return;

    const { camera, basis } = renderCtx;
    const activeFloat = totalSegs * prog;
    const activeCount = Math.min(totalSegs, Math.ceil(activeFloat));

    const proj = new Array(activeCount + 1);
    let minD = Infinity;
    let maxD = -Infinity;
    for (let i = 0; i <= activeCount; i++) {
      const p = pts[i];
      if (!p) {
        proj[i] = null;
        continue;
      }
      const pr = camera.project(p, renderCtx.t, basis);
      if (pr.visible) {
        proj[i] = pr;
        if (pr.depth < minD) minD = pr.depth;
        if (pr.depth > maxD) maxD = pr.depth;
      } else {
        proj[i] = null;
      }
    }
    // Compute [minD, maxD] across the FULL curve so already-drawn segments never flicker as progress animates 0 -> 1
    if (this.depthFade && activeCount < totalSegs) {
      const { camDir, target } = basis;
      const dist = camera.distance;
      const near = camera.nearClip;
      for (let i = activeCount + 1; i <= totalSegs; i++) {
        const p = pts[i];
        if (!p) continue;
        const cz = (p[0] - target[0]) * camDir[0] + (p[1] - target[1]) * camDir[1] + (p[2] - target[2]) * camDir[2];
        const camDist = dist - cz;
        if (camDist > near) {
          if (camDist < minD) minD = camDist;
          if (camDist > maxD) maxD = camDist;
        }
      }
    }
    const dSpan = Math.max(1e-6, maxD - minD);
    const baseColor = parseCssColor3D(this.stroke);
    const bgColor = parseCssColor3D(PALETTE.bg);
    const effectiveAlpha = this.opacity * baseColor.a;
    const segLineCap = (activeCount > 1 && effectiveAlpha < 0.99) ? 'butt' : 'round';

    for (let i = 0; i < activeCount; i++) {
      const a = proj[i];
      const b = proj[i + 1];
      if (!a || !b) continue;

      let bx = b.x;
      let by = b.y;
      let bd = b.depth;
      if (i === activeCount - 1 && activeFloat < activeCount) {
        const frac = clamp(activeFloat - i, 0, 1);
        if (frac <= 1e-6) continue;
        bx = lerp(a.x, b.x, frac);
        by = lerp(a.y, b.y, frac);
        bd = lerp(a.depth, b.depth, frac);
      }

      const depth = 0.5 * (a.depth + bd);
      let segStroke = this.stroke;
      if (this.depthFade && Number.isFinite(minD)) {
        const dn = clamp((depth - minD) / dSpan, 0, 1);
        const fade = lerp(1.0, 0.45, dn);
        const r = clamp(Math.round(lerp(bgColor.r, baseColor.r, fade)), 0, 255);
        const g = clamp(Math.round(lerp(bgColor.g, baseColor.g, fade)), 0, 255);
        const bCh = clamp(Math.round(lerp(bgColor.b, baseColor.b, fade)), 0, 255);
        segStroke = baseColor.a >= 0.999
          ? `rgb(${r}, ${g}, ${bCh})`
          : `rgba(${r}, ${g}, ${bCh}, ${Number(baseColor.a.toFixed(4))})`;
      }

      out.push({
        kind: 'segment',
        x1: a.x,
        y1: a.y,
        x2: bx,
        y2: by,
        depth,
        layerBias: this.layerBias,
        stroke: segStroke,
        strokeWidth: this.strokeWidth,
        lineCap: segLineCap,
        opacity: this.opacity,
      });
    }
  }

  snapshotState() {
    return {
      points: Array.isArray(this.points) ? this.points.map((pt) => (pt === null ? null : [...pt])) : null,
      tRange: [...this.tRange],
      samples: this.samples,
      progress: this.progress,
      stroke: this.stroke,
      strokeWidth: this.strokeWidth,
      depthFade: this.depthFade,
      visible: this.visible,
      opacity: this.opacity,
      layerBias: this.layerBias,
    };
  }

  restoreSnapshot(snap) {
    if (!snap) return this;
    if (Object.hasOwn(snap, 'points')) {
      this.points = Array.isArray(snap.points) ? snap.points.map((pt) => (pt === null ? null : [...pt])) : null;
    }
    this.tRange = [...snap.tRange];
    this.samples = snap.samples;
    this.progress = snap.progress;
    this.stroke = snap.stroke;
    this.strokeWidth = snap.strokeWidth;
    this.depthFade = snap.depthFade;
    this.visible = snap.visible;
    this.opacity = snap.opacity;
    this.layerBias = snap.layerBias;
    return this;
  }

  captureInitialState() {
    this._initialState = this.snapshotState();
    return this;
  }

  resetToInitialState() {
    if (this._initialState) this.restoreSnapshot(this._initialState);
    return this;
  }
}

// ============================================================================
// 3. Platonic & Archimedean Polyhedra (Exact Topology + Outward Orientation)
// ============================================================================

function orientFacesOutward(vertices, faces) {
  return faces.map((face) => {
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (let i = 0; i < face.length; i++) {
      const v = vertices[face[i]];
      cx += v[0];
      cy += v[1];
      cz += v[2];
    }
    const invN = 1 / face.length;
    const centroid = [cx * invN, cy * invN, cz * invN];
    const v0 = vertices[face[0]];
    const v1 = vertices[face[1]];
    const v2 = vertices[face[2]];
    const n = vec3Cross(vec3Sub(v1, v0), vec3Sub(v2, v0));
    if (vec3Dot(centroid, n) < 0) {
      return [...face].reverse();
    }
    return [...face];
  });
}

function sortRingCCW(indices, vertices, outwardAxis) {
  const axis = vec3Normalize(outwardAxis);
  const ref = Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = vec3Normalize(vec3Cross(ref, axis));
  const v = vec3Cross(axis, u);
  return [...indices].sort((ia, ib) => {
    const a = vertices[ia];
    const b = vertices[ib];
    const angA = Math.atan2(vec3Dot(a, v), vec3Dot(a, u));
    const angB = Math.atan2(vec3Dot(b, v), vec3Dot(b, u));
    return angA - angB;
  });
}

function buildTetrahedronMesh() {
  const vertices = [
    vec3Normalize([1, 1, 1]),
    vec3Normalize([1, -1, -1]),
    vec3Normalize([-1, 1, -1]),
    vec3Normalize([-1, -1, 1]),
  ];
  const faces = orientFacesOutward(vertices, [
    [0, 1, 2],
    [0, 3, 1],
    [0, 2, 3],
    [1, 3, 2],
  ]);
  return { vertices, faces };
}

function buildCubeMesh() {
  const s = 1 / Math.sqrt(3);
  const vertices = [
    [-s, -s, -s],
    [s, -s, -s],
    [s, s, -s],
    [-s, s, -s],
    [-s, -s, s],
    [s, -s, s],
    [s, s, s],
    [-s, s, s],
  ];
  const faces = orientFacesOutward(vertices, [
    [4, 5, 6, 7], // +z
    [1, 0, 3, 2], // -z
    [1, 2, 6, 5], // +x
    [0, 4, 7, 3], // -x
    [3, 7, 6, 2], // +y
    [0, 1, 5, 4], // -y
  ]);
  return { vertices, faces };
}

function buildOctahedronMesh() {
  const vertices = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1],
  ];
  const faces = orientFacesOutward(vertices, [
    [0, 2, 4],
    [2, 1, 4],
    [1, 3, 4],
    [3, 0, 4],
    [2, 0, 5],
    [1, 2, 5],
    [3, 1, 5],
    [0, 3, 5],
  ]);
  return { vertices, faces };
}

function buildIcosahedronMesh() {
  const phi = (1 + Math.sqrt(5)) * 0.5;
  const raw = [
    [0, -1, -phi], [0, 1, -phi], [0, -1, phi], [0, 1, phi],
    [-1, -phi, 0], [1, -phi, 0], [-1, phi, 0], [1, phi, 0],
    [-phi, 0, -1], [-phi, 0, 1], [phi, 0, -1], [phi, 0, 1],
  ];
  const vertices = raw.map((v) => vec3Normalize(v));

  // Exact edge length on unit sphere is 2 / sqrt(1 + phi^2)
  const edgeLen = 2 / Math.hypot(1, phi);
  const tol = 1e-4;
  const adj = Array.from({ length: 12 }, () => new Set());
  for (let i = 0; i < 12; i++) {
    for (let j = i + 1; j < 12; j++) {
      if (Math.abs(vec3Length(vec3Sub(vertices[i], vertices[j])) - edgeLen) < tol) {
        adj[i].add(j);
        adj[j].add(i);
      }
    }
  }

  const rawFaces = [];
  for (let i = 0; i < 12; i++) {
    for (let j = i + 1; j < 12; j++) {
      if (!adj[i].has(j)) continue;
      for (let k = j + 1; k < 12; k++) {
        if (adj[i].has(k) && adj[j].has(k)) {
          rawFaces.push([i, j, k]);
        }
      }
    }
  }
  const faces = orientFacesOutward(vertices, rawFaces);
  return { vertices, faces };
}

function buildDodecahedronMesh(ico) {
  // Exact geometric dual of the icosahedron:
  // 20 vertices = normalized centroids of icosahedron's 20 triangular faces;
  // 12 pentagonal faces = for each of 12 icosahedron vertices, its 5 incident face centroids ordered CCW.
  const vertices = ico.faces.map(([a, b, c]) => {
    const va = ico.vertices[a];
    const vb = ico.vertices[b];
    const vc = ico.vertices[c];
    return vec3Normalize([va[0] + vb[0] + vc[0], va[1] + vb[1] + vc[1], va[2] + vb[2] + vc[2]]);
  });

  const rawFaces = [];
  for (let vi = 0; vi < ico.vertices.length; vi++) {
    const incident = [];
    for (let fi = 0; fi < ico.faces.length; fi++) {
      if (ico.faces[fi].includes(vi)) {
        incident.push(fi);
      }
    }
    rawFaces.push(sortRingCCW(incident, vertices, ico.vertices[vi]));
  }
  const faces = orientFacesOutward(vertices, rawFaces);
  return { vertices, faces };
}

function buildTruncatedIcosahedronMesh(ico) {
  // Exact 1/3 edge truncation of the icosahedron (C60 fullerene / soccer ball):
  // V = 60, E = 90, F = 32 (12 regular pentagons + 20 regular hexagons), V - E + F = 2.
  const vertices = [];
  const dirEdgeToIdx = new Map();
  const adj = Array.from({ length: ico.vertices.length }, () => new Set());

  const getOrCreateTruncVertex = (a, b) => {
    const key = `${a}->${b}`;
    if (dirEdgeToIdx.has(key)) return dirEdgeToIdx.get(key);
    const va = ico.vertices[a];
    const vb = ico.vertices[b];
    // All 60 (2*va + vb)/3 points have identical Euclidean norm, so normalizing preserves exact planarity.
    const pt = vec3Normalize([
      (2 * va[0] + vb[0]) / 3,
      (2 * va[1] + vb[1]) / 3,
      (2 * va[2] + vb[2]) / 3,
    ]);
    const idx = vertices.length;
    vertices.push(pt);
    dirEdgeToIdx.set(key, idx);
    return idx;
  };

  for (const [a, b, c] of ico.faces) {
    adj[a].add(b); adj[a].add(c);
    adj[b].add(a); adj[b].add(c);
    adj[c].add(a); adj[c].add(b);
    getOrCreateTruncVertex(a, b);
    getOrCreateTruncVertex(b, a);
    getOrCreateTruncVertex(b, c);
    getOrCreateTruncVertex(c, b);
    getOrCreateTruncVertex(c, a);
    getOrCreateTruncVertex(a, c);
  }

  const rawFaces = [];

  // 12 regular pentagons (one per icosahedron vertex)
  for (let a = 0; a < ico.vertices.length; a++) {
    const ringVerts = [...adj[a]].map((b) => getOrCreateTruncVertex(a, b));
    rawFaces.push(sortRingCCW(ringVerts, vertices, ico.vertices[a]));
  }

  // 20 regular hexagons (one per icosahedron face, already outward CCW)
  for (const [a, b, c] of ico.faces) {
    rawFaces.push([
      getOrCreateTruncVertex(a, b),
      getOrCreateTruncVertex(b, a),
      getOrCreateTruncVertex(b, c),
      getOrCreateTruncVertex(c, b),
      getOrCreateTruncVertex(c, a),
      getOrCreateTruncVertex(a, c),
    ]);
  }

  const faces = orientFacesOutward(vertices, rawFaces);
  return { vertices, faces };
}

function freezeMesh(mesh) {
  return Object.freeze({
    vertices: Object.freeze(mesh.vertices.map((v) => Object.freeze([...v]))),
    faces: Object.freeze(mesh.faces.map((f) => Object.freeze([...f]))),
  });
}

const _TETRA = freezeMesh(buildTetrahedronMesh());
const _CUBE = freezeMesh(buildCubeMesh());
const _OCTA = freezeMesh(buildOctahedronMesh());
const _ICO = freezeMesh(buildIcosahedronMesh());
const _DODECA = freezeMesh(buildDodecahedronMesh(_ICO));
const _TRUNC_ICO = freezeMesh(buildTruncatedIcosahedronMesh(_ICO));

export const POLYHEDRON_PRESETS = Object.freeze({
  tetrahedron: _TETRA,
  cube: _CUBE,
  hexahedron: _CUBE,
  octahedron: _OCTA,
  dodecahedron: _DODECA,
  icosahedron: _ICO,
  truncatedIcosahedron: _TRUNC_ICO,
});

/**
 * Compute exact Euler polyhedron topology { V, E, F, eulerCharacteristic }.
 */
export function computePolyhedronTopology(vertices, faces) {
  if (!Array.isArray(vertices) || vertices.length === 0) {
    throw new TypeError('computePolyhedronTopology requires a non-empty vertices array');
  }
  if (!Array.isArray(faces) || faces.length === 0) {
    throw new TypeError('computePolyhedronTopology requires a non-empty faces array');
  }
  const V = vertices.length;
  for (let i = 0; i < V; i++) {
    normalizeVec3(vertices[i], `vertices[${i}]`);
  }
  const edgeSet = new Set();
  for (let fi = 0; fi < faces.length; fi++) {
    const face = faces[fi];
    if (!Array.isArray(face) || face.length < 3) {
      throw new RangeError(`faces[${fi}] must be an array of at least 3 vertex indices`);
    }
    const seenVerts = new Set();
    for (let k = 0; k < face.length; k++) {
      const a = face[k];
      if (!Number.isInteger(a) || a < 0 || a >= V) {
        throw new RangeError(`faces[${fi}][${k}] index ${a} out of bounds [0, ${V - 1}]`);
      }
      if (seenVerts.has(a)) {
        throw new RangeError(`faces[${fi}] contains duplicate vertex index ${a}`);
      }
      seenVerts.add(a);
    }
    for (let k = 0; k < face.length; k++) {
      const a = face[k];
      const b = face[(k + 1) % face.length];
      const lo = a < b ? a : b;
      const hi = a < b ? b : a;
      edgeSet.add(`${lo}:${hi}`);
    }
  }
  const E = edgeSet.size;
  const F = faces.length;
  return {
    V,
    E,
    F,
    eulerCharacteristic: V - E + F,
  };
}

function buildEulerXYZMatrix(rx, ry, rz) {
  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);
  // R = Rz(rz) * Ry(ry) * Rx(rx)
  return [
    [cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx],
    [sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx],
    [-sy, cy * sx, cy * cx],
  ];
}

export class Polyhedron3D {
  constructor(opts = {}) {
    const o = opts && typeof opts === 'object' ? opts : {};

    const hasVerts = o.vertices !== undefined && o.vertices !== null;
    const hasFaces = o.faces !== undefined && o.faces !== null;
    if (hasVerts !== hasFaces) {
      throw new TypeError('Polyhedron3D requires both vertices and faces arrays when specifying a custom mesh');
    }
    if (hasVerts && hasFaces) {
      computePolyhedronTopology(o.vertices, o.faces);
      this.preset = null;
      this._baseVertices = o.vertices.map((v) => normalizeVec3(v));
      this._faces = o.faces.map((f) => [...f]);
    } else {
      const presetName = o.preset ?? 'icosahedron';
      if (typeof presetName !== 'string' || !POLYHEDRON_PRESETS[presetName]) {
        throw new RangeError(
          `Unknown Polyhedron3D preset "${String(presetName)}". Valid presets: ${Object.keys(POLYHEDRON_PRESETS).join(', ')}`,
        );
      }
      this.preset = presetName;
      const spec = POLYHEDRON_PRESETS[presetName];
      this._baseVertices = spec.vertices.map((v) => [...v]);
      this._faces = spec.faces.map((f) => [...f]);
    }

    this.radius = o.radius !== undefined ? assertPositiveFinite(o.radius, 'Polyhedron3D.radius') : 1.5;
    this.center = o.center !== undefined ? normalizeVec3(o.center, 'Polyhedron3D.center') : [0, 0, 0];
    this.rotation = o.rotation !== undefined ? normalizeVec3(o.rotation, 'Polyhedron3D.rotation') : [0, 0, 0];
    this.explode = o.explode !== undefined ? Math.max(0, assertFinite(o.explode, 'Polyhedron3D.explode')) : 0;

    this.fill = o.fill !== undefined ? o.fill : PALETTE.accentSlate;
    this.pentagonFill = o.pentagonFill ?? null;
    this.stroke = o.stroke !== undefined ? o.stroke : PALETTE.ink;
    this.strokeWidth = o.strokeWidth !== undefined
      ? Math.max(0, assertFinite(o.strokeWidth, 'Polyhedron3D.strokeWidth'))
      : 1.4;
    this.fillOpacity = o.fillOpacity !== undefined
      ? clamp(assertFinite(o.fillOpacity, 'Polyhedron3D.fillOpacity'), 0, 1)
      : 0.85;
    this.backfaceCull = o.backfaceCull !== undefined ? Boolean(o.backfaceCull) : true;
    this.showVertices = Boolean(o.showVertices ?? false);
    this.vertexColor = o.vertexColor ?? PALETTE.accentAmber;
    this.vertexRadius = o.vertexRadius !== undefined
      ? assertPositiveFinite(o.vertexRadius, 'Polyhedron3D.vertexRadius')
      : 3.5;

    this.visible = o.visible !== false;
    this.opacity = o.opacity !== undefined ? clamp(assertFinite(o.opacity, 'Polyhedron3D.opacity'), 0, 1) : 1;
    this.layerBias = o.layerBias !== undefined ? assertFinite(o.layerBias, 'Polyhedron3D.layerBias') : 0;

    this._initialState = null;
  }

  getTopology() {
    return computePolyhedronTopology(this._baseVertices, this._faces);
  }

  hasPentagonFaces() {
    return this._faces.some((f) => f.length === 5);
  }

  hasNonPentagonFaces() {
    return this._faces.some((f) => f.length !== 5);
  }

  collectDrawItems(renderCtx, out) {
    const { camera, basis, lightDir, ambientLight, specularStrength } = renderCtx;
    const [rx, ry, rz] = this.rotation;
    const R = buildEulerXYZMatrix(rx, ry, rz);
    const [cx, cy, cz] = this.center;
    const rad = this.radius;

    const worldVerts = this._baseVertices.map(([vx, vy, vz]) => [
      cx + (R[0][0] * vx + R[0][1] * vy + R[0][2] * vz) * rad,
      cy + (R[1][0] * vx + R[1][1] * vy + R[1][2] * vz) * rad,
      cz + (R[2][0] * vx + R[2][1] * vy + R[2][2] * vz) * rad,
    ]);

    const hasPentagon = Boolean(this.pentagonFill) && this.hasPentagonFaces();
    const hasNonPentagon = this.hasNonPentagonFaces();
    const fillAlpha = this.fill ? parseCssColor3D(this.fill).a : 0;
    const pentAlpha = this.pentagonFill ? parseCssColor3D(this.pentagonFill).a : 0;
    let minFaceFillAlpha;
    if (hasPentagon && hasNonPentagon) {
      minFaceFillAlpha = Math.min(fillAlpha, pentAlpha);
    } else if (hasPentagon) {
      minFaceFillAlpha = pentAlpha;
    } else {
      minFaceFillAlpha = fillAlpha;
    }
    const effectiveFaceAlpha = minFaceFillAlpha * this.fillOpacity * this.opacity;
    const allowBackfaceCull = this.backfaceCull && effectiveFaceAlpha >= 0.99 && Math.abs(this.explode) <= 1e-6;
    const isOrtho = camera.projection === 'orthographic';
    const camPos = basis.camPos;
    const camDir = basis.camDir;

    for (let fi = 0; fi < this._faces.length; fi++) {
      const face = this._faces[fi];
      const m = face.length;

      let fcx = 0;
      let fcy = 0;
      let fcz = 0;
      for (let k = 0; k < m; k++) {
        const v = worldVerts[face[k]];
        fcx += v[0];
        fcy += v[1];
        fcz += v[2];
      }
      fcx /= m;
      fcy /= m;
      fcz /= m;

      // Newell's method across all m edges (robust on concave polygons & collinear prefixes)
      let nx = 0;
      let ny = 0;
      let nz = 0;
      for (let k = 0; k < m; k++) {
        const curr = worldVerts[face[k]];
        const next = worldVerts[face[(k + 1) % m]];
        nx += (curr[1] - next[1]) * (curr[2] + next[2]);
        ny += (curr[2] - next[2]) * (curr[0] + next[0]);
        nz += (curr[0] - next[0]) * (curr[1] + next[1]);
      }
      const nLen = Math.hypot(nx, ny, nz);
      const isDegenerate = nLen <= 1e-12;
      if (!isDegenerate) {
        nx /= nLen;
        ny /= nLen;
        nz /= nLen;
      } else {
        nx = 0;
        ny = 0;
        nz = 0;
      }

      if (allowBackfaceCull) {
        if (isDegenerate) continue;
        const facing = isOrtho
          ? (nx * camDir[0] + ny * camDir[1] + nz * camDir[2])
          : (nx * (camPos[0] - fcx) + ny * (camPos[1] - fcy) + nz * (camPos[2] - fcz));
        if (facing < 0) {
          continue;
        }
      }

      const exp = isDegenerate ? 0 : this.explode;
      const pts = new Array(m);
      let depthSum = 0;
      let allVisible = true;
      for (let k = 0; k < m; k++) {
        const v = worldVerts[face[k]];
        const pt3 = exp !== 0 ? [v[0] + nx * exp, v[1] + ny * exp, v[2] + nz * exp] : v;
        const pr = camera.project(pt3, renderCtx.t, basis);
        if (!pr.visible) {
          allVisible = false;
          break;
        }
        pts[k] = pr;
        depthSum += pr.depth;
      }
      if (!allVisible) continue;

      const baseFill = (this.pentagonFill && m === 5) ? this.pentagonFill : this.fill;
      const fill = baseFill && this.fillOpacity > 0.001
        ? shadeColor3D(baseFill, [nx, ny, nz], camDir, lightDir, ambientLight, specularStrength, this.fillOpacity)
        : null;

      out.push({
        kind: 'face',
        pts,
        depth: depthSum / m,
        layerBias: this.layerBias,
        fill,
        stroke: this.strokeWidth > 0 ? this.stroke : null,
        strokeWidth: this.strokeWidth,
        opacity: this.opacity,
      });
    }

    if (this.showVertices) {
      for (let i = 0; i < worldVerts.length; i++) {
        const pr = camera.project(worldVerts[i], renderCtx.t, basis);
        if (!pr.visible) continue;
        out.push({
          kind: 'point',
          x: pr.x,
          y: pr.y,
          radius: this.vertexRadius,
          depth: pr.depth,
          layerBias: this.layerBias + 0.03,
          fill: this.vertexColor,
          stroke: null,
          strokeWidth: 0,
          opacity: this.opacity,
        });
      }
    }
  }

  snapshotState() {
    return {
      radius: this.radius,
      center: [...this.center],
      rotation: [...this.rotation],
      explode: this.explode,
      fill: this.fill,
      pentagonFill: this.pentagonFill,
      stroke: this.stroke,
      strokeWidth: this.strokeWidth,
      fillOpacity: this.fillOpacity,
      backfaceCull: this.backfaceCull,
      showVertices: this.showVertices,
      vertexColor: this.vertexColor,
      vertexRadius: this.vertexRadius,
      visible: this.visible,
      opacity: this.opacity,
      layerBias: this.layerBias,
    };
  }

  restoreSnapshot(snap) {
    if (!snap) return this;
    this.radius = snap.radius;
    this.center = [...snap.center];
    this.rotation = [...snap.rotation];
    this.explode = snap.explode;
    this.fill = snap.fill;
    this.pentagonFill = snap.pentagonFill;
    this.stroke = snap.stroke;
    this.strokeWidth = snap.strokeWidth;
    this.fillOpacity = snap.fillOpacity;
    this.backfaceCull = snap.backfaceCull;
    this.showVertices = snap.showVertices;
    this.vertexColor = snap.vertexColor;
    this.vertexRadius = snap.vertexRadius;
    this.visible = snap.visible;
    this.opacity = snap.opacity;
    this.layerBias = snap.layerBias;
    return this;
  }

  captureInitialState() {
    this._initialState = this.snapshotState();
    return this;
  }

  resetToInitialState() {
    if (this._initialState) this.restoreSnapshot(this._initialState);
    return this;
  }
}

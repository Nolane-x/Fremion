/**
 * Pure Canvas2D 3D Axes, Vectors, Planes, Tangent Planes & 3D Linear Transformations (W8-M3 / ADR-033)
 *
 * - ThreeDAxes: subdivided X/Y/Z axes, XY grid, ticks, arrows, NFC labels, c2p3, plotSurface/plotCurve3D/addVector
 * - Vector3D & Arrow3D: subdivided shafts for accurate surface-piercing Painter's sort + 3D faceted cone arrowheads
 * - Plane3D & TangentPlane3D: subdivided quads + live central-difference tangent plane & surface normal
 * - decomposePolar3x3, interpolateMatrix3x3 (Higham Newton polar + Rodrigues SO(3) axis-angle) & LinearTransform3D
 * - 100% browser-safe pure JS ESM, integer-frame deterministic, zero WebGL/Three.js.
 */

import { PALETTE, TYPOGRAPHY } from '../core/palette.js';
import { clamp, lerp } from '../core/easing.js';
import { normalizeNfc } from './text-node.js';
import {
  normalizeVec3,
  vec3Add,
  vec3Sub,
  vec3Scale,
  vec3Dot,
  vec3Cross,
  vec3Length,
  vec3Normalize,
  vec3Lerp,
  normalizeMatrix3x3,
  mat3MulVec3,
  mat3Mul,
  mat3Determinant,
  mat3Transpose,
  mat3Inverse,
  parseCssColor3D,
  shadeColor3D,
} from './camera-3d.js';
import { ParametricSurface3D, ParametricCurve3D } from './surfaces-3d.js';

const IDENTITY_3X3 = Object.freeze([
  Object.freeze([1, 0, 0]),
  Object.freeze([0, 1, 0]),
  Object.freeze([0, 0, 1]),
]);

const VALID_INTERPOLATIONS = new Set(['linear', 'polar']);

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

function assertNonNegFinite(val, label) {
  const n = assertFinite(val, label);
  if (n < 0) {
    throw new RangeError(`${label} must be >= 0, got ${val}`);
  }
  return n;
}

function assertIntAtLeast(val, min, label) {
  if (typeof val !== 'number' || !Number.isInteger(val) || val < min) {
    throw new RangeError(`${label} must be an integer >= ${min}, got ${val}`);
  }
  return val;
}

function normalizeAxisRange(range, label) {
  if (!Array.isArray(range) || range.length < 2) {
    throw new TypeError(`${label} must be [min, max, step?]`);
  }
  const min = assertFinite(range[0], `${label}[0]`);
  const max = assertFinite(range[1], `${label}[1]`);
  const span = max - min;
  if (!Number.isFinite(span) || span <= 0) {
    throw new RangeError(`${label} must satisfy max > min with finite span, got [${min}, ${max}]`);
  }
  const step = range[2] !== undefined ? assertPositiveFinite(range[2], `${label}[2]`) : 1;
  return [min, max, step];
}

function normalizeRange2(range, label) {
  if (!Array.isArray(range) || range.length < 2) {
    throw new TypeError(`${label} must be [min, max]`);
  }
  const min = assertFinite(range[0], `${label}[0]`);
  const max = assertFinite(range[1], `${label}[1]`);
  const span = max - min;
  if (!Number.isFinite(span) || span <= 0) {
    throw new RangeError(`${label} must satisfy max > min with finite span, got [${min}, ${max}]`);
  }
  return [min, max];
}

function buildOrthonormalPair(unitNormal) {
  const ref = Math.abs(unitNormal[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = vec3Normalize(vec3Cross(ref, unitNormal));
  const v = vec3Normalize(vec3Cross(unitNormal, u));
  return { u, v };
}

function generateRangeTicks(min, max, step) {
  const ticks = [];
  const startIdx = Math.ceil((min - 1e-9) / step);
  const endIdx = Math.floor((max + 1e-9) / step);
  const maxCount = 200;
  if (!Number.isFinite(startIdx) || !Number.isFinite(endIdx) || endIdx - startIdx > maxCount) {
    const stride = (max - min) / 10;
    for (let i = 0; i <= 10; i++) {
      ticks.push(normZero(min + i * stride));
    }
    return ticks;
  }
  for (let i = startIdx; i <= endIdx; i++) {
    const val = i * step;
    if (val >= min - 1e-9 && val <= max + 1e-9) {
      ticks.push(normZero(Number(val.toFixed(9))));
    }
  }
  return ticks;
}

function emitSubdividedSegment3D(renderCtx, out, pStart, pEnd, subdivisions, style) {
  const { camera, basis, t } = renderCtx;
  const n = Math.max(1, subdivisions);
  const styleOpacity = style.opacity ?? 1;
  const strokeAlpha = typeof style.stroke === 'string' ? parseCssColor3D(style.stroke).a : 1;
  const effectiveAlpha = styleOpacity * strokeAlpha;
  const segCap = (n > 1 && effectiveAlpha < 0.99) ? 'butt' : (style.lineCap ?? 'round');
  let prevProj = camera.project(pStart, t, basis);
  for (let i = 1; i <= n; i++) {
    const frac = i / n;
    const currPt = [
      lerp(pStart[0], pEnd[0], frac),
      lerp(pStart[1], pEnd[1], frac),
      lerp(pStart[2], pEnd[2], frac),
    ];
    const currProj = camera.project(currPt, t, basis);
    if (prevProj.visible && currProj.visible) {
      out.push({
        kind: 'segment',
        x1: prevProj.x,
        y1: prevProj.y,
        x2: currProj.x,
        y2: currProj.y,
        depth: 0.5 * (prevProj.depth + currProj.depth),
        layerBias: style.layerBias ?? 0,
        stroke: style.stroke,
        strokeWidth: style.strokeWidth,
        lineCap: segCap,
        lineDash: style.lineDash,
        opacity: styleOpacity,
      });
    }
    prevProj = currProj;
  }
}

function emitConeHead3D(renderCtx, out, baseCenter, tip, unitDir, radius, segments, style) {
  const { camera, basis, t, lightDir, ambientLight, specularStrength } = renderCtx;
  if (radius <= 1e-6) return;
  const { u, v } = buildOrthonormalPair(unitDir);
  const tipProj = camera.project(tip, t, basis);
  if (!tipProj.visible) return;

  const ringPts3 = new Array(segments);
  const ringProj = new Array(segments);
  for (let i = 0; i < segments; i++) {
    const ang = (i / segments) * Math.PI * 2;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const pt = [
      baseCenter[0] + radius * (ca * u[0] + sa * v[0]),
      baseCenter[1] + radius * (ca * u[1] + sa * v[1]),
      baseCenter[2] + radius * (ca * u[2] + sa * v[2]),
    ];
    ringPts3[i] = pt;
    ringProj[i] = camera.project(pt, t, basis);
  }

  for (let i = 0; i < segments; i++) {
    const next = (i + 1) % segments;
    const p0 = ringProj[i];
    const p1 = ringProj[next];
    if (!p0.visible || !p1.visible) continue;

    const e1 = vec3Sub(ringPts3[next], ringPts3[i]);
    const e2 = vec3Sub(tip, ringPts3[i]);
    const rawN = vec3Cross(e1, e2);
    const nLen = Math.hypot(rawN[0], rawN[1], rawN[2]);
    const normal = nLen > 1e-12 ? [rawN[0] / nLen, rawN[1] / nLen, rawN[2] / nLen] : unitDir;
    const shaded = shadeColor3D(style.color, normal, basis.camDir, lightDir, ambientLight, specularStrength);

    out.push({
      kind: 'face',
      pts: [p0, p1, tipProj],
      depth: (p0.depth + p1.depth + tipProj.depth) / 3,
      layerBias: (style.layerBias ?? 0) + 0.01,
      fill: shaded,
      stroke: shaded,
      strokeWidth: 0.5,
      opacity: style.opacity ?? 1,
    });
  }
}

// ============================================================================
// 1. Vector3D & Arrow3D
// ============================================================================

export class Vector3D {
  constructor(opts = {}) {
    const o = opts && typeof opts === 'object' ? opts : {};

    this.start = o.start !== undefined ? normalizeVec3(o.start, 'Vector3D.start') : [0, 0, 0];
    if (o.end !== undefined) {
      this.end = normalizeVec3(o.end, 'Vector3D.end');
    } else if (o.vector !== undefined) {
      const v = normalizeVec3(o.vector, 'Vector3D.vector');
      this.end = vec3Add(this.start, v);
    } else {
      this.end = [1, 1, 1];
    }

    this.shaftSubdivisions = assertIntAtLeast(o.shaftSubdivisions ?? 20, 1, 'Vector3D.shaftSubdivisions');
    this.color = o.color ?? PALETTE.accentAmber;
    this.strokeWidth = o.strokeWidth !== undefined
      ? assertPositiveFinite(o.strokeWidth, 'Vector3D.strokeWidth')
      : 3;
    this.headLength = o.headLength !== undefined
      ? assertNonNegFinite(o.headLength, 'Vector3D.headLength')
      : 0.28;
    this.headRadius = o.headRadius !== undefined
      ? assertNonNegFinite(o.headRadius, 'Vector3D.headRadius')
      : 0.11;
    this.headSegments = assertIntAtLeast(o.headSegments ?? 8, 3, 'Vector3D.headSegments');
    this.progress = o.progress !== undefined ? assertFinite(o.progress, 'Vector3D.progress') : 1;

    this.label = o.label !== undefined && o.label !== null ? normalizeNfc(String(o.label)) : null;
    this.labelColor = o.labelColor ?? null;
    if (o.labelOffset !== undefined && o.labelOffset !== null) {
      if (!Array.isArray(o.labelOffset) || o.labelOffset.length < 2) {
        throw new TypeError('Vector3D.labelOffset must be [ox, oy]');
      }
      this.labelOffset = [
        assertFinite(o.labelOffset[0], 'Vector3D.labelOffset[0]'),
        assertFinite(o.labelOffset[1], 'Vector3D.labelOffset[1]'),
      ];
    } else {
      this.labelOffset = [0, -16];
    }
    this.labelFontSize = o.labelFontSize !== undefined
      ? assertPositiveFinite(o.labelFontSize, 'Vector3D.labelFontSize')
      : 16;

    this.visible = o.visible !== false;
    this.opacity = o.opacity !== undefined ? clamp(assertFinite(o.opacity, 'Vector3D.opacity'), 0, 1) : 1;
    this.layerBias = o.layerBias !== undefined ? assertFinite(o.layerBias, 'Vector3D.layerBias') : 0.02;

    this._initialState = null;
  }

  collectDrawItems(renderCtx, out) {
    const p = clamp(this.progress, 0, 1);
    if (p <= 1e-6) return;

    const tip = vec3Lerp(this.start, this.end, p);
    const d = vec3Sub(tip, this.start);
    const len = vec3Length(d);
    if (len < 1e-9) return;

    const u = vec3Scale(d, 1 / len);
    const effHeadLen = this.headLength > 0 ? Math.min(this.headLength, len * 0.45) : 0;
    const effHeadRadius = this.headLength > 0 ? this.headRadius * (effHeadLen / this.headLength) : 0;
    const shaftEnd = effHeadLen > 0 ? vec3Sub(tip, vec3Scale(u, effHeadLen)) : tip;

    emitSubdividedSegment3D(renderCtx, out, this.start, shaftEnd, this.shaftSubdivisions, {
      stroke: this.color,
      strokeWidth: this.strokeWidth,
      layerBias: this.layerBias,
      opacity: this.opacity,
      lineCap: 'round',
    });

    if (effHeadLen > 1e-6 && effHeadRadius > 1e-6) {
      emitConeHead3D(renderCtx, out, shaftEnd, tip, u, effHeadRadius, this.headSegments, {
        color: this.color,
        layerBias: this.layerBias,
        opacity: this.opacity,
      });
    }

    if (this.label) {
      const tipProj = renderCtx.camera.project(tip, renderCtx.t, renderCtx.basis);
      if (tipProj.visible) {
        out.push({
          kind: 'label',
          x: tipProj.x + this.labelOffset[0],
          y: tipProj.y + this.labelOffset[1],
          text: this.label,
          color: this.labelColor ?? this.color,
          fontSize: this.labelFontSize,
          fontFamily: TYPOGRAPHY.sans,
          depth: tipProj.depth,
          layerBias: this.layerBias + 0.04,
          opacity: this.opacity,
        });
      }
    }
  }

  snapshotState() {
    return {
      start: [...this.start],
      end: [...this.end],
      shaftSubdivisions: this.shaftSubdivisions,
      color: this.color,
      strokeWidth: this.strokeWidth,
      headLength: this.headLength,
      headRadius: this.headRadius,
      headSegments: this.headSegments,
      progress: this.progress,
      label: this.label,
      labelColor: this.labelColor,
      labelOffset: [...this.labelOffset],
      labelFontSize: this.labelFontSize,
      visible: this.visible,
      opacity: this.opacity,
      layerBias: this.layerBias,
    };
  }

  restoreSnapshot(snap) {
    if (!snap) return this;
    this.start = [...snap.start];
    this.end = [...snap.end];
    this.shaftSubdivisions = snap.shaftSubdivisions;
    this.color = snap.color;
    this.strokeWidth = snap.strokeWidth;
    this.headLength = snap.headLength;
    this.headRadius = snap.headRadius;
    this.headSegments = snap.headSegments;
    this.progress = snap.progress;
    this.label = snap.label;
    this.labelColor = snap.labelColor;
    this.labelOffset = [...snap.labelOffset];
    this.labelFontSize = snap.labelFontSize;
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

export class Arrow3D extends Vector3D {}

// ============================================================================
// 2. ThreeDAxes
// ============================================================================

export class ThreeDAxes {
  constructor(opts = {}) {
    const o = opts && typeof opts === 'object' ? opts : {};

    this.xRange = normalizeAxisRange(o.xRange ?? [-3, 3, 1], 'ThreeDAxes.xRange');
    this.yRange = normalizeAxisRange(o.yRange ?? [-3, 3, 1], 'ThreeDAxes.yRange');
    this.zRange = normalizeAxisRange(o.zRange ?? [-2.5, 2.5, 1], 'ThreeDAxes.zRange');

    this.xLength = assertPositiveFinite(
      o.xLength !== undefined ? o.xLength : (this.xRange[1] - this.xRange[0]),
      'ThreeDAxes.xLength',
    );
    this.yLength = assertPositiveFinite(
      o.yLength !== undefined ? o.yLength : (this.yRange[1] - this.yRange[0]),
      'ThreeDAxes.yLength',
    );
    this.zLength = assertPositiveFinite(
      o.zLength !== undefined ? o.zLength : (this.zRange[1] - this.zRange[0]),
      'ThreeDAxes.zLength',
    );

    this.axisSubdivisions = assertIntAtLeast(o.axisSubdivisions ?? 16, 1, 'ThreeDAxes.axisSubdivisions');
    this.showGridXY = o.showGridXY !== undefined ? Boolean(o.showGridXY) : true;
    this.showTicks = o.showTicks !== undefined ? Boolean(o.showTicks) : true;
    this.tickSize = o.tickSize !== undefined ? assertPositiveFinite(o.tickSize, 'ThreeDAxes.tickSize') : 0.12;
    this.showArrows = o.showArrows !== undefined ? Boolean(o.showArrows) : true;
    this.showAxisLabels = o.showAxisLabels !== undefined ? Boolean(o.showAxisLabels) : true;

    this.xLabel = normalizeNfc(String(o.xLabel ?? 'x'));
    this.yLabel = normalizeNfc(String(o.yLabel ?? 'y'));
    this.zLabel = normalizeNfc(String(o.zLabel ?? 'z'));

    this.axisColor = o.axisColor ?? PALETTE.inkMuted;
    this.gridColor = o.gridColor ?? PALETTE.inkFaint;
    this.labelColor = o.labelColor ?? PALETTE.ink;
    this.axisWidth = o.axisWidth !== undefined ? assertPositiveFinite(o.axisWidth, 'ThreeDAxes.axisWidth') : 1.8;
    this.gridWidth = o.gridWidth !== undefined ? assertPositiveFinite(o.gridWidth, 'ThreeDAxes.gridWidth') : 1.0;
    this.labelFontSize = o.labelFontSize !== undefined
      ? assertPositiveFinite(o.labelFontSize, 'ThreeDAxes.labelFontSize')
      : 16;

    this.visible = o.visible !== false;
    this.opacity = o.opacity !== undefined ? clamp(assertFinite(o.opacity, 'ThreeDAxes.opacity'), 0, 1) : 1;
    this.layerBias = o.layerBias !== undefined ? assertFinite(o.layerBias, 'ThreeDAxes.layerBias') : 0;

    this._initialState = null;
  }

  c2p3(x, y, z) {
    const mx = assertFinite(x, 'ThreeDAxes.c2p3.x');
    const my = assertFinite(y, 'ThreeDAxes.c2p3.y');
    const mz = assertFinite(z, 'ThreeDAxes.c2p3.z');

    const [xMin, xMax] = this.xRange;
    const [yMin, yMax] = this.yRange;
    const [zMin, zMax] = this.zRange;

    const ox = (xMin <= 0 && xMax >= 0) ? 0 : (xMin + xMax) * 0.5;
    const oy = (yMin <= 0 && yMax >= 0) ? 0 : (yMin + yMax) * 0.5;
    const oz = (zMin <= 0 && zMax >= 0) ? 0 : (zMin + zMax) * 0.5;

    return [
      normZero(((mx - ox) / (xMax - xMin)) * this.xLength),
      normZero(((my - oy) / (yMax - yMin)) * this.yLength),
      normZero(((mz - oz) / (zMax - zMin)) * this.zLength),
    ];
  }

  plotSurface(zFn, opts = {}) {
    if (typeof zFn !== 'function') {
      throw new TypeError('ThreeDAxes.plotSurface requires a function zFn(x, y)');
    }
    const o = opts && typeof opts === 'object' ? opts : {};
    const uRange = o.uRange ?? [this.xRange[0], this.xRange[1]];
    const vRange = o.vRange ?? [this.yRange[0], this.yRange[1]];
    return new ParametricSurface3D({
      ...o,
      uRange,
      vRange,
      fn: (x, y) => {
        const z = zFn(x, y);
        if (typeof z !== 'number' || !Number.isFinite(z)) return [NaN, NaN, NaN];
        return this.c2p3(x, y, z);
      },
    });
  }

  plotCurve3D(fn, opts = {}) {
    if (typeof fn !== 'function') {
      throw new TypeError('ThreeDAxes.plotCurve3D requires a function fn(t) -> [x, y, z]');
    }
    const o = opts && typeof opts === 'object' ? opts : {};
    return new ParametricCurve3D({
      ...o,
      fn: (t) => {
        try {
          const pt = normalizeVec3(fn(t), 'ThreeDAxes.plotCurve3D.pt');
          return this.c2p3(pt[0], pt[1], pt[2]);
        } catch {
          return [NaN, NaN, NaN];
        }
      },
    });
  }

  addVector(v, opts = {}) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const startRaw = o.start !== undefined ? normalizeVec3(o.start, 'ThreeDAxes.addVector.start') : [0, 0, 0];
    const vecRaw = normalizeVec3(v, 'ThreeDAxes.addVector.v');
    const endRaw = vec3Add(startRaw, vecRaw);
    return new Vector3D({
      ...o,
      start: this.c2p3(startRaw[0], startRaw[1], startRaw[2]),
      end: this.c2p3(endRaw[0], endRaw[1], endRaw[2]),
    });
  }

  collectDrawItems(renderCtx, out) {
    const [xMin, xMax, xStep] = this.xRange;
    const [yMin, yMax, yStep] = this.yRange;
    const [zMin, zMax, zStep] = this.zRange;

    const xTicks = generateRangeTicks(xMin, xMax, xStep);
    const yTicks = generateRangeTicks(yMin, yMax, yStep);
    const zTicks = generateRangeTicks(zMin, zMax, zStep);

    const zPlane = (zMin <= 0 && zMax >= 0) ? 0 : zMin;
    const yZero = (yMin <= 0 && yMax >= 0) ? 0 : yMin;
    const xZero = (xMin <= 0 && xMax >= 0) ? 0 : xMin;

    // 1. Subdivided XY reference grid (per grid cell for clean surface-piercing sort)
    if (this.showGridXY) {
      const gridStyle = {
        stroke: this.gridColor,
        strokeWidth: this.gridWidth,
        layerBias: this.layerBias - 0.01,
        opacity: this.opacity,
        lineCap: 'butt',
      };
      const xPts = xTicks.length >= 2 ? xTicks : [xMin, xMax];
      const yPts = yTicks.length >= 2 ? yTicks : [yMin, yMax];

      for (let ix = 0; ix < xPts.length; ix++) {
        const xv = xPts[ix];
        for (let iy = 0; iy < yPts.length - 1; iy++) {
          const pA = this.c2p3(xv, yPts[iy], zPlane);
          const pB = this.c2p3(xv, yPts[iy + 1], zPlane);
          emitSubdividedSegment3D(renderCtx, out, pA, pB, 1, gridStyle);
        }
      }
      for (let iy = 0; iy < yPts.length; iy++) {
        const yv = yPts[iy];
        for (let ix = 0; ix < xPts.length - 1; ix++) {
          const pA = this.c2p3(xPts[ix], yv, zPlane);
          const pB = this.c2p3(xPts[ix + 1], yv, zPlane);
          emitSubdividedSegment3D(renderCtx, out, pA, pB, 1, gridStyle);
        }
      }
    }

    // 2. Subdivided X, Y, Z axes (default 16 segments each so surfaces cleanly pierce/occlude axes)
    const axisStyle = {
      stroke: this.axisColor,
      strokeWidth: this.axisWidth,
      layerBias: this.layerBias,
      opacity: this.opacity,
      lineCap: 'round',
    };

    const xA = this.c2p3(xMin, yZero, zPlane);
    const xB = this.c2p3(xMax, yZero, zPlane);
    const yA = this.c2p3(xZero, yMin, zPlane);
    const yB = this.c2p3(xZero, yMax, zPlane);
    const zA = this.c2p3(xZero, yZero, zMin);
    const zB = this.c2p3(xZero, yZero, zMax);

    emitSubdividedSegment3D(renderCtx, out, xA, xB, this.axisSubdivisions, axisStyle);
    emitSubdividedSegment3D(renderCtx, out, yA, yB, this.axisSubdivisions, axisStyle);
    emitSubdividedSegment3D(renderCtx, out, zA, zB, this.axisSubdivisions, axisStyle);

    // 3. Ticks along X, Y, Z
    if (this.showTicks) {
      const tickStyle = {
        stroke: this.axisColor,
        strokeWidth: Math.max(1, this.axisWidth * 0.7),
        layerBias: this.layerBias,
        opacity: this.opacity * 0.85,
      };
      const ts = this.tickSize * 0.5;
      for (const xv of xTicks) {
        if (Math.abs(xv - xZero) < 1e-6) continue;
        const p = this.c2p3(xv, yZero, zPlane);
        emitSubdividedSegment3D(renderCtx, out, [p[0], p[1] - ts, p[2]], [p[0], p[1] + ts, p[2]], 1, tickStyle);
      }
      for (const yv of yTicks) {
        if (Math.abs(yv - yZero) < 1e-6) continue;
        const p = this.c2p3(xZero, yv, zPlane);
        emitSubdividedSegment3D(renderCtx, out, [p[0] - ts, p[1], p[2]], [p[0] + ts, p[1], p[2]], 1, tickStyle);
      }
      for (const zv of zTicks) {
        if (Math.abs(zv - zPlane) < 1e-6) continue;
        const p = this.c2p3(xZero, yZero, zv);
        emitSubdividedSegment3D(renderCtx, out, [p[0] - ts, p[1], p[2]], [p[0] + ts, p[1], p[2]], 1, tickStyle);
      }
    }

    // 4. Axis arrow tips
    if (this.showArrows) {
      const headLen = 0.2;
      const headRad = 0.065;
      const arrowStyle = { color: this.axisColor, layerBias: this.layerBias, opacity: this.opacity };
      emitConeHead3D(renderCtx, out, xB, [xB[0] + headLen, xB[1], xB[2]], [1, 0, 0], headRad, 6, arrowStyle);
      emitConeHead3D(renderCtx, out, yB, [yB[0], yB[1] + headLen, yB[2]], [0, 1, 0], headRad, 6, arrowStyle);
      emitConeHead3D(renderCtx, out, zB, [zB[0], zB[1], zB[2] + headLen], [0, 0, 1], headRad, 6, arrowStyle);
    }

    // 5. Axis labels
    if (this.showAxisLabels) {
      const pad = this.showArrows ? 0.42 : 0.28;
      const labels = [
        { pt: [xB[0] + pad, xB[1], xB[2]], text: this.xLabel },
        { pt: [yB[0], yB[1] + pad, yB[2]], text: this.yLabel },
        { pt: [zB[0], zB[1], zB[2] + pad], text: this.zLabel },
      ];
      for (const item of labels) {
        if (!item.text) continue;
        const pr = renderCtx.camera.project(item.pt, renderCtx.t, renderCtx.basis);
        if (!pr.visible) continue;
        out.push({
          kind: 'label',
          x: pr.x,
          y: pr.y,
          text: item.text,
          color: this.labelColor,
          fontSize: this.labelFontSize,
          fontFamily: TYPOGRAPHY.math,
          depth: pr.depth,
          layerBias: this.layerBias + 0.05,
          opacity: this.opacity,
        });
      }
    }
  }

  snapshotState() {
    return {
      xRange: [...this.xRange],
      yRange: [...this.yRange],
      zRange: [...this.zRange],
      xLength: this.xLength,
      yLength: this.yLength,
      zLength: this.zLength,
      axisSubdivisions: this.axisSubdivisions,
      showGridXY: this.showGridXY,
      showTicks: this.showTicks,
      tickSize: this.tickSize,
      showArrows: this.showArrows,
      showAxisLabels: this.showAxisLabels,
      xLabel: this.xLabel,
      yLabel: this.yLabel,
      zLabel: this.zLabel,
      axisColor: this.axisColor,
      gridColor: this.gridColor,
      labelColor: this.labelColor,
      axisWidth: this.axisWidth,
      gridWidth: this.gridWidth,
      labelFontSize: this.labelFontSize,
      visible: this.visible,
      opacity: this.opacity,
      layerBias: this.layerBias,
    };
  }

  restoreSnapshot(snap) {
    if (!snap) return this;
    this.xRange = [...snap.xRange];
    this.yRange = [...snap.yRange];
    this.zRange = [...snap.zRange];
    this.xLength = snap.xLength;
    this.yLength = snap.yLength;
    this.zLength = snap.zLength;
    this.axisSubdivisions = snap.axisSubdivisions;
    this.showGridXY = snap.showGridXY;
    this.showTicks = snap.showTicks;
    this.tickSize = snap.tickSize;
    this.showArrows = snap.showArrows;
    this.showAxisLabels = snap.showAxisLabels;
    this.xLabel = snap.xLabel;
    this.yLabel = snap.yLabel;
    this.zLabel = snap.zLabel;
    this.axisColor = snap.axisColor;
    this.gridColor = snap.gridColor;
    this.labelColor = snap.labelColor;
    this.axisWidth = snap.axisWidth;
    this.gridWidth = snap.gridWidth;
    this.labelFontSize = snap.labelFontSize;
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
// 3. Plane3D & TangentPlane3D
// ============================================================================

function emitSubdividedPlaneQuads(renderCtx, out, center, uVec, vVec, uRange, vRange, uSegs, vSegs, style) {
  const { camera, basis, t } = renderCtx;
  const stride = vSegs + 1;
  const proj = new Array((uSegs + 1) * stride);

  for (let iu = 0; iu <= uSegs; iu++) {
    const u = lerp(uRange[0], uRange[1], iu / uSegs);
    const rowOff = iu * stride;
    for (let iv = 0; iv <= vSegs; iv++) {
      const v = lerp(vRange[0], vRange[1], iv / vSegs);
      const pt = [
        center[0] + u * uVec[0] + v * vVec[0],
        center[1] + u * uVec[1] + v * vVec[1],
        center[2] + u * uVec[2] + v * vVec[2],
      ];
      const pr = camera.project(pt, t, basis);
      proj[rowOff + iv] = pr.visible ? pr : null;
    }
  }

  for (let iu = 0; iu < uSegs; iu++) {
    const r0 = iu * stride;
    const r1 = (iu + 1) * stride;
    for (let iv = 0; iv < vSegs; iv++) {
      const p00 = proj[r0 + iv];
      const p10 = proj[r1 + iv];
      const p11 = proj[r1 + iv + 1];
      const p01 = proj[r0 + iv + 1];
      if (!p00 || !p10 || !p11 || !p01) continue;
      out.push({
        kind: 'face',
        pts: [p00, p10, p11, p01],
        depth: 0.25 * (p00.depth + p10.depth + p11.depth + p01.depth),
        layerBias: style.layerBias ?? 0,
        fill: style.fill,
        stroke: style.strokeWidth > 0 ? style.stroke : null,
        strokeWidth: style.strokeWidth,
        opacity: style.opacity ?? 1,
      });
    }
  }
}

export class Plane3D {
  constructor(opts = {}) {
    const o = opts && typeof opts === 'object' ? opts : {};

    this.point = o.point !== undefined ? normalizeVec3(o.point, 'Plane3D.point') : [0, 0, 0];
    const hasU = o.uVec !== undefined && o.uVec !== null;
    const hasV = o.vVec !== undefined && o.vVec !== null;
    if (hasU !== hasV) {
      throw new TypeError('Plane3D requires both uVec and vVec when specifying an explicit tangent basis');
    }
    this.uVec = hasU ? vec3Normalize(o.uVec) : null;
    this.vVec = hasV ? vec3Normalize(o.vVec) : null;
    if (this.uVec && this.vVec) {
      this.normal = vec3Normalize(vec3Cross(this.uVec, this.vVec));
    } else {
      this.normal = o.normal !== undefined ? vec3Normalize(o.normal) : [0, 0, 1];
      const basis = buildOrthonormalPair(this.normal);
      this.uVec = basis.u;
      this.vVec = basis.v;
    }

    this.uRange = normalizeRange2(o.uRange ?? [-2, 2], 'Plane3D.uRange');
    this.vRange = normalizeRange2(o.vRange ?? [-2, 2], 'Plane3D.vRange');
    this.uSegments = assertIntAtLeast(o.uSegments ?? 8, 1, 'Plane3D.uSegments');
    this.vSegments = assertIntAtLeast(o.vSegments ?? 8, 1, 'Plane3D.vSegments');

    this.fill = o.fill !== undefined ? o.fill : 'rgba(96, 165, 250, 0.22)';
    this.stroke = o.stroke !== undefined ? o.stroke : 'rgba(96, 165, 250, 0.55)';
    this.strokeWidth = o.strokeWidth !== undefined
      ? assertNonNegFinite(o.strokeWidth, 'Plane3D.strokeWidth')
      : 1;
    this.showNormal = Boolean(o.showNormal ?? false);
    this.normalColor = o.normalColor ?? PALETTE.accentAmber;
    this.normalLength = o.normalLength !== undefined
      ? assertPositiveFinite(o.normalLength, 'Plane3D.normalLength')
      : 1.2;

    this.visible = o.visible !== false;
    this.opacity = o.opacity !== undefined ? clamp(assertFinite(o.opacity, 'Plane3D.opacity'), 0, 1) : 1;
    this.layerBias = o.layerBias !== undefined ? assertFinite(o.layerBias, 'Plane3D.layerBias') : 0;

    this._initialState = null;
  }

  collectDrawItems(renderCtx, out) {
    emitSubdividedPlaneQuads(
      renderCtx,
      out,
      this.point,
      this.uVec,
      this.vVec,
      this.uRange,
      this.vRange,
      this.uSegments,
      this.vSegments,
      {
        fill: this.fill,
        stroke: this.stroke,
        strokeWidth: this.strokeWidth,
        layerBias: this.layerBias,
        opacity: this.opacity,
      },
    );

    if (this.showNormal) {
      const nVec = new Vector3D({
        start: this.point,
        end: vec3Add(this.point, vec3Scale(this.normal, this.normalLength)),
        color: this.normalColor,
        shaftSubdivisions: 12,
        strokeWidth: 2.6,
        headLength: 0.24,
        headRadius: 0.09,
        opacity: this.opacity,
        layerBias: this.layerBias + 0.02,
      });
      nVec.collectDrawItems(renderCtx, out);
    }
  }

  snapshotState() {
    return {
      point: [...this.point],
      normal: [...this.normal],
      uVec: [...this.uVec],
      vVec: [...this.vVec],
      uRange: [...this.uRange],
      vRange: [...this.vRange],
      uSegments: this.uSegments,
      vSegments: this.vSegments,
      fill: this.fill,
      stroke: this.stroke,
      strokeWidth: this.strokeWidth,
      showNormal: this.showNormal,
      normalColor: this.normalColor,
      normalLength: this.normalLength,
      visible: this.visible,
      opacity: this.opacity,
      layerBias: this.layerBias,
    };
  }

  restoreSnapshot(snap) {
    if (!snap) return this;
    this.point = [...snap.point];
    this.normal = [...snap.normal];
    this.uVec = [...snap.uVec];
    this.vVec = [...snap.vVec];
    this.uRange = [...snap.uRange];
    this.vRange = [...snap.vRange];
    this.uSegments = snap.uSegments;
    this.vSegments = snap.vSegments;
    this.fill = snap.fill;
    this.stroke = snap.stroke;
    this.strokeWidth = snap.strokeWidth;
    this.showNormal = snap.showNormal;
    this.normalColor = snap.normalColor;
    this.normalLength = snap.normalLength;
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

export class TangentPlane3D {
  constructor(opts = {}) {
    const o = opts && typeof opts === 'object' ? opts : {};

    if (typeof o.fn === 'function') {
      this.fn = o.fn;
    } else if (typeof o.zFn === 'function') {
      const zFn = o.zFn;
      this.fn = (x, y) => [x, y, zFn(x, y)];
    } else {
      throw new TypeError('TangentPlane3D requires fn(u, v) or zFn(x, y)');
    }

    this.u0 = o.u0 !== undefined ? assertFinite(o.u0, 'TangentPlane3D.u0') : 0;
    this.v0 = o.v0 !== undefined ? assertFinite(o.v0, 'TangentPlane3D.v0') : 0;
    this.size = o.size !== undefined ? assertPositiveFinite(o.size, 'TangentPlane3D.size') : 1.6;
    this.segments = assertIntAtLeast(o.segments ?? 6, 1, 'TangentPlane3D.segments');
    this.eps = o.eps !== undefined ? assertPositiveFinite(o.eps, 'TangentPlane3D.eps') : 1e-4;

    this.showNormal = o.showNormal !== undefined ? Boolean(o.showNormal) : true;
    this.showContactDot = o.showContactDot !== undefined ? Boolean(o.showContactDot) : true;
    this.fill = o.fill !== undefined ? o.fill : 'rgba(234, 179, 8, 0.22)';
    this.stroke = o.stroke !== undefined ? o.stroke : 'rgba(234, 179, 8, 0.72)';
    this.strokeWidth = o.strokeWidth !== undefined
      ? assertNonNegFinite(o.strokeWidth, 'TangentPlane3D.strokeWidth')
      : 1.2;
    this.normalColor = o.normalColor ?? PALETTE.accentAmber;
    this.normalLength = o.normalLength !== undefined
      ? assertPositiveFinite(o.normalLength, 'TangentPlane3D.normalLength')
      : 1.25;
    this.dotColor = o.dotColor ?? PALETTE.inkPure;
    this.dotRadius = o.dotRadius !== undefined
      ? assertPositiveFinite(o.dotRadius, 'TangentPlane3D.dotRadius')
      : 4.5;

    this.visible = o.visible !== false;
    this.opacity = o.opacity !== undefined ? clamp(assertFinite(o.opacity, 'TangentPlane3D.opacity'), 0, 1) : 1;
    this.layerBias = o.layerBias !== undefined ? assertFinite(o.layerBias, 'TangentPlane3D.layerBias') : 0.01;

    this._initialState = null;
  }

  _evalSurface(u, v) {
    try {
      const pt = this.fn(u, v);
      return normalizeVec3(pt, 'TangentPlane3D.eval');
    } catch {
      return null;
    }
  }

  evaluateFrameAt(u0 = this.u0, v0 = this.v0) {
    const p0 = this._evalSurface(u0, v0);
    const puP = this._evalSurface(u0 + this.eps, v0);
    const puM = this._evalSurface(u0 - this.eps, v0);
    const pvP = this._evalSurface(u0, v0 + this.eps);
    const pvM = this._evalSurface(u0, v0 - this.eps);
    if (!p0 || !puP || !puM || !pvP || !pvM) return null;

    const inv2e = 0.5 / this.eps;
    const ru = vec3Scale(vec3Sub(puP, puM), inv2e);
    const rv = vec3Scale(vec3Sub(pvP, pvM), inv2e);
    const rawN = vec3Cross(ru, rv);
    const nLen = vec3Length(rawN);
    if (nLen < 1e-10) return null;

    const normal = vec3Scale(rawN, 1 / nLen);
    const ruLen = vec3Length(ru);
    const t1 = ruLen > 1e-10 ? vec3Scale(ru, 1 / ruLen) : buildOrthonormalPair(normal).u;
    const t2 = vec3Normalize(vec3Cross(normal, t1));
    return { point: p0, ru, rv, normal, t1, t2 };
  }

  collectDrawItems(renderCtx, out) {
    const frame = this.evaluateFrameAt(this.u0, this.v0);
    if (!frame) return;

    const half = this.size * 0.5;
    emitSubdividedPlaneQuads(
      renderCtx,
      out,
      frame.point,
      frame.t1,
      frame.t2,
      [-half, half],
      [-half, half],
      this.segments,
      this.segments,
      {
        fill: this.fill,
        stroke: this.stroke,
        strokeWidth: this.strokeWidth,
        layerBias: this.layerBias,
        opacity: this.opacity,
      },
    );

    if (this.showContactDot) {
      const pr = renderCtx.camera.project(frame.point, renderCtx.t, renderCtx.basis);
      if (pr.visible) {
        out.push({
          kind: 'point',
          x: pr.x,
          y: pr.y,
          radius: this.dotRadius,
          depth: pr.depth,
          layerBias: this.layerBias + 0.04,
          fill: this.dotColor,
          stroke: PALETTE.bg,
          strokeWidth: 1.2,
          opacity: this.opacity,
        });
      }
    }

    if (this.showNormal) {
      const nVec = new Vector3D({
        start: frame.point,
        end: vec3Add(frame.point, vec3Scale(frame.normal, this.normalLength)),
        color: this.normalColor,
        shaftSubdivisions: 12,
        strokeWidth: 2.8,
        headLength: 0.24,
        headRadius: 0.095,
        opacity: this.opacity,
        layerBias: this.layerBias + 0.03,
      });
      nVec.collectDrawItems(renderCtx, out);
    }
  }

  snapshotState() {
    return {
      u0: this.u0,
      v0: this.v0,
      size: this.size,
      segments: this.segments,
      eps: this.eps,
      showNormal: this.showNormal,
      showContactDot: this.showContactDot,
      fill: this.fill,
      stroke: this.stroke,
      strokeWidth: this.strokeWidth,
      normalColor: this.normalColor,
      normalLength: this.normalLength,
      dotColor: this.dotColor,
      dotRadius: this.dotRadius,
      visible: this.visible,
      opacity: this.opacity,
      layerBias: this.layerBias,
    };
  }

  restoreSnapshot(snap) {
    if (!snap) return this;
    this.u0 = snap.u0;
    this.v0 = snap.v0;
    this.size = snap.size;
    this.segments = snap.segments;
    this.eps = snap.eps;
    this.showNormal = snap.showNormal;
    this.showContactDot = snap.showContactDot;
    this.fill = snap.fill;
    this.stroke = snap.stroke;
    this.strokeWidth = snap.strokeWidth;
    this.normalColor = snap.normalColor;
    this.normalLength = snap.normalLength;
    this.dotColor = snap.dotColor;
    this.dotRadius = snap.dotRadius;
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
// 4. 3x3 Polar Decomposition (Higham Newton + Rodrigues) & LinearTransform3D
// ============================================================================

function mat3FrobeniusNorm(M) {
  let sum = 0;
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      sum += M[r][c] * M[r][c];
    }
  }
  return Math.sqrt(sum);
}

function mat3FrobeniusDiff(A, B) {
  let sum = 0;
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      const d = A[r][c] - B[r][c];
      sum += d * d;
    }
  }
  return Math.sqrt(sum);
}

function lerpMat3(A, B, t) {
  return [
    [normZero(lerp(A[0][0], B[0][0], t)), normZero(lerp(A[0][1], B[0][1], t)), normZero(lerp(A[0][2], B[0][2], t))],
    [normZero(lerp(A[1][0], B[1][0], t)), normZero(lerp(A[1][1], B[1][1], t)), normZero(lerp(A[1][2], B[1][2], t))],
    [normZero(lerp(A[2][0], B[2][0], t)), normZero(lerp(A[2][1], B[2][1], t)), normZero(lerp(A[2][2], B[2][2], t))],
  ];
}

function rodriguesMatrix3x3(axis, theta) {
  const [ux, uy, uz] = vec3Normalize(axis);
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  const t = 1 - c;
  return [
    [normZero(c + ux * ux * t), normZero(ux * uy * t - uz * s), normZero(ux * uz * t + uy * s)],
    [normZero(uy * ux * t + uz * s), normZero(c + uy * uy * t), normZero(uy * uz * t - ux * s)],
    [normZero(uz * ux * t - uy * s), normZero(uz * uy * t + ux * s), normZero(c + uz * uz * t)],
  ];
}

function mat3MaxAbs(M) {
  let maxA = 0;
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      const a = Math.abs(M[r][c]);
      if (a > maxA) maxA = a;
    }
  }
  return maxA;
}

function isSingularMat3ScaleRelative(M, eps = 1e-10) {
  const maxAbs = mat3MaxAbs(M);
  if (!Number.isFinite(maxAbs) || maxAbs === 0) return true;
  const Ms = [
    [M[0][0] / maxAbs, M[0][1] / maxAbs, M[0][2] / maxAbs],
    [M[1][0] / maxAbs, M[1][1] / maxAbs, M[1][2] / maxAbs],
    [M[2][0] / maxAbs, M[2][1] / maxAbs, M[2][2] / maxAbs],
  ];
  return Math.abs(mat3Determinant(Ms)) < eps;
}

function extractAxisAngleSO3(R) {
  const trace = R[0][0] + R[1][1] + R[2][2];
  const skew = [R[2][1] - R[1][2], R[0][2] - R[2][0], R[1][0] - R[0][1]];
  const skewLen = Math.hypot(skew[0], skew[1], skew[2]);
  const angle = Math.atan2(skewLen, trace - 1);

  if (angle < 1e-12) {
    return { axis: [0, 0, 1], angle: 0 };
  }

  if (Math.PI - angle < 1e-3) {
    // Near 180 deg: 0.5*(R + R^T) - cos(angle)*I = (1 - cos(angle)) * u * u^T (exact symmetric outer product).
    const c = Math.cos(angle);
    const S = [
      [R[0][0] - c, 0.5 * (R[0][1] + R[1][0]), 0.5 * (R[0][2] + R[2][0])],
      [0.5 * (R[1][0] + R[0][1]), R[1][1] - c, 0.5 * (R[1][2] + R[2][1])],
      [0.5 * (R[2][0] + R[0][2]), 0.5 * (R[2][1] + R[1][2]), R[2][2] - c],
    ];
    let bestCol = 0;
    if (S[1][1] > S[bestCol][bestCol]) bestCol = 1;
    if (S[2][2] > S[bestCol][bestCol]) bestCol = 2;
    const raw = [S[0][bestCol], S[1][bestCol], S[2][bestCol]];
    const len = Math.hypot(raw[0], raw[1], raw[2]);
    let axis = len > 1e-12
      ? [normZero(raw[0] / len), normZero(raw[1] / len), normZero(raw[2] / len)]
      : [0, 0, 1];
    // Resolve ±u sign ambiguity using the skew-symmetric part 2*sin(angle)*u
    if (axis[0] * skew[0] + axis[1] * skew[1] + axis[2] * skew[2] < 0) {
      axis = [normZero(-axis[0]), normZero(-axis[1]), normZero(-axis[2])];
    }
    return { axis, angle: normZero(angle) };
  }

  const axis = skewLen > 1e-15
    ? [normZero(skew[0] / skewLen), normZero(skew[1] / skewLen), normZero(skew[2] / skewLen)]
    : [0, 0, 1];
  return { axis, angle: normZero(angle) };
}

/**
 * Exact 3x3 polar decomposition M = R * S via scale-normalized Higham-scaled Newton iteration:
 *   R_{k+1} = 0.5 * (gamma_k * R_k + (1 / gamma_k) * R_k^{-T})
 * Converges quadratically to < 1e-12 for all non-singular 3x3 matrices (det > 0 and det < 0)
 * regardless of global scale (e.g. 1e-5*I or 1e150*I).
 */
export function decomposePolar3x3(matrix) {
  const M = normalizeMatrix3x3(matrix, 'decomposePolar3x3.matrix');
  const maxAbs = mat3MaxAbs(M);

  if (!Number.isFinite(maxAbs) || maxAbs === 0) {
    return {
      R: IDENTITY_3X3.map((r) => [...r]),
      S: M.map((r) => [...r]),
      axis: [0, 0, 1],
      angle: 0,
      det: 0,
      singular: true,
      reflected: false,
    };
  }

  const Ms = [
    [M[0][0] / maxAbs, M[0][1] / maxAbs, M[0][2] / maxAbs],
    [M[1][0] / maxAbs, M[1][1] / maxAbs, M[1][2] / maxAbs],
    [M[2][0] / maxAbs, M[2][1] / maxAbs, M[2][2] / maxAbs],
  ];
  const detS = mat3Determinant(Ms);
  const rawDet = detS * maxAbs * maxAbs * maxAbs;
  const det = Number.isFinite(rawDet) ? normZero(rawDet) : (detS < 0 ? -Infinity : Infinity);

  if (Math.abs(detS) < 1e-10) {
    return {
      R: IDENTITY_3X3.map((r) => [...r]),
      S: M.map((r) => [...r]),
      axis: [0, 0, 1],
      angle: 0,
      det,
      singular: true,
      reflected: false,
    };
  }

  let R = Ms.map((r) => [...r]);
  for (let iter = 0; iter < 24; iter++) {
    let invR;
    try {
      invR = mat3Inverse(R, 1e-14);
    } catch {
      break;
    }
    const invRT = mat3Transpose(invR);
    const normR = mat3FrobeniusNorm(R);
    const normInv = mat3FrobeniusNorm(invRT);
    const gamma = normR > 1e-12 && normInv > 1e-12 ? Math.sqrt(normInv / normR) : 1;
    const invGamma = 1 / gamma;

    const nextR = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        nextR[r][c] = normZero(0.5 * (gamma * R[r][c] + invGamma * invRT[r][c]));
      }
    }
    const diff = mat3FrobeniusDiff(nextR, R);
    R = nextR;
    if (diff < 1e-13) break;
  }

  // Symmetric positive-definite factor Ss = 0.5 * (R^T Ms + (R^T Ms)^T), then S = maxAbs * Ss
  const RtMs = mat3Mul(mat3Transpose(R), Ms);
  const S = [
    [
      normZero(maxAbs * RtMs[0][0]),
      normZero(maxAbs * 0.5 * (RtMs[0][1] + RtMs[1][0])),
      normZero(maxAbs * 0.5 * (RtMs[0][2] + RtMs[2][0])),
    ],
    [
      normZero(maxAbs * 0.5 * (RtMs[1][0] + RtMs[0][1])),
      normZero(maxAbs * RtMs[1][1]),
      normZero(maxAbs * 0.5 * (RtMs[1][2] + RtMs[2][1])),
    ],
    [
      normZero(maxAbs * 0.5 * (RtMs[2][0] + RtMs[0][2])),
      normZero(maxAbs * 0.5 * (RtMs[2][1] + RtMs[1][2])),
      normZero(maxAbs * RtMs[2][2]),
    ],
  ];

  const reflected = detS < 0;
  let axis = [0, 0, 1];
  let angle = 0;
  if (!reflected) {
    const aa = extractAxisAngleSO3(R);
    axis = aa.axis;
    angle = aa.angle;
  }

  return {
    R,
    S,
    axis,
    angle,
    det,
    singular: false,
    reflected,
  };
}

/**
 * Interpolate 3x3 matrices in 'linear' or 'polar' mode.
 * For 'polar' with det(to * from^-1) > 0, rotates smoothly via Rodrigues exp(p * theta * [u]_x)
 * without collapsing through zero (e.g. R_z(pi) stays det > 0 for all p in [0, 1]).
 */
export function interpolateMatrix3x3(fromMatrix, toMatrix, progress, mode = 'linear') {
  const A = normalizeMatrix3x3(fromMatrix, 'interpolateMatrix3x3.from');
  const B = normalizeMatrix3x3(toMatrix, 'interpolateMatrix3x3.to');
  const p = assertFinite(progress, 'interpolateMatrix3x3.progress');
  if (typeof mode !== 'string' || !VALID_INTERPOLATIONS.has(mode)) {
    throw new RangeError(`interpolateMatrix3x3 mode must be 'linear' or 'polar', got ${String(mode)}`);
  }

  if (mode === 'linear') {
    return lerpMat3(A, B, p);
  }

  const scaleA = mat3MaxAbs(A);
  if (!Number.isFinite(scaleA) || scaleA === 0) {
    return lerpMat3(A, B, p);
  }
  const As = [
    [A[0][0] / scaleA, A[0][1] / scaleA, A[0][2] / scaleA],
    [A[1][0] / scaleA, A[1][1] / scaleA, A[1][2] / scaleA],
    [A[2][0] / scaleA, A[2][1] / scaleA, A[2][2] / scaleA],
  ];
  if (Math.abs(mat3Determinant(As)) < 1e-10) {
    return lerpMat3(A, B, p);
  }
  let rel;
  try {
    const invAs = mat3Inverse(As, 1e-12);
    const Bs = [
      [B[0][0] / scaleA, B[0][1] / scaleA, B[0][2] / scaleA],
      [B[1][0] / scaleA, B[1][1] / scaleA, B[1][2] / scaleA],
      [B[2][0] / scaleA, B[2][1] / scaleA, B[2][2] / scaleA],
    ];
    rel = mat3Mul(Bs, invAs);
  } catch {
    return lerpMat3(A, B, p);
  }
  const dec = decomposePolar3x3(rel);
  if (dec.singular || dec.reflected) {
    return lerpMat3(A, B, p);
  }

  const Rp = rodriguesMatrix3x3(dec.axis, dec.angle * p);
  const Sp = lerpMat3(IDENTITY_3X3, dec.S, p);
  return mat3Mul(mat3Mul(Rp, Sp), A);
}

const UNIT_CUBE_VERTS = Object.freeze([
  [0, 0, 0],
  [1, 0, 0],
  [1, 1, 0],
  [0, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [1, 1, 1],
  [0, 1, 1],
]);

const UNIT_CUBE_EDGES = Object.freeze([
  [0, 1], [1, 2], [2, 3], [3, 0],
  [4, 5], [5, 6], [6, 7], [7, 4],
  [0, 4], [1, 5], [2, 6], [3, 7],
]);

const UNIT_CUBE_FACES = Object.freeze([
  [4, 5, 6, 7], // +z
  [1, 0, 3, 2], // -z
  [1, 2, 6, 5], // +x
  [0, 4, 7, 3], // -x
  [3, 7, 6, 2], // +y
  [0, 1, 5, 4], // -y
]);

export class LinearTransform3D {
  constructor(opts = {}) {
    const o = opts && typeof opts === 'object' ? opts : {};

    this.allowSingular = Boolean(o.allowSingular ?? false);

    if (o.matrices !== undefined && o.matrices !== null) {
      if (!Array.isArray(o.matrices) || o.matrices.length === 0) {
        throw new RangeError('LinearTransform3D.matrices must be a non-empty array of 3x3 matrices');
      }
      this.matrices = o.matrices.map((m, idx) => {
        const norm = normalizeMatrix3x3(m, `LinearTransform3D.matrices[${idx}]`);
        if (!this.allowSingular && isSingularMat3ScaleRelative(norm, 1e-10)) {
          throw new RangeError(`LinearTransform3D.matrices[${idx}] is singular (set allowSingular: true to permit)`);
        }
        return norm;
      });
      if (!this.allowSingular) {
        let acc = IDENTITY_3X3.map((r) => [...r]);
        for (let i = 0; i < this.matrices.length; i++) {
          acc = mat3Mul(this.matrices[i], acc);
          if (isSingularMat3ScaleRelative(acc, 1e-10)) {
            throw new RangeError(`LinearTransform3D composed product at stage ${i} is singular (set allowSingular: true to permit)`);
          }
        }
      }
      this.matrix = this.matrices[this.matrices.length - 1].map((r) => [...r]);
    } else {
      this.matrices = null;
      const m = o.matrix !== undefined ? normalizeMatrix3x3(o.matrix, 'LinearTransform3D.matrix') : IDENTITY_3X3.map((r) => [...r]);
      if (!this.allowSingular && isSingularMat3ScaleRelative(m, 1e-10)) {
        throw new RangeError('LinearTransform3D.matrix is singular (set allowSingular: true to permit)');
      }
      this.matrix = m;
    }

    this.progress = o.progress !== undefined ? assertFinite(o.progress, 'LinearTransform3D.progress') : 1;
    const interp = o.interpolation ?? 'polar';
    if (typeof interp !== 'string' || !VALID_INTERPOLATIONS.has(interp)) {
      throw new RangeError(`LinearTransform3D.interpolation must be 'linear' or 'polar', got ${String(interp)}`);
    }
    this.interpolation = interp;

    this.showBasisVectors = o.showBasisVectors !== undefined ? Boolean(o.showBasisVectors) : true;
    this.showBasisLabels = o.showBasisLabels !== undefined ? Boolean(o.showBasisLabels) : true;
    this.basisIColor = o.basisIColor ?? PALETTE.accentAmber;
    this.basisJColor = o.basisJColor ?? PALETTE.accentSlate;
    this.basisKColor = o.basisKColor ?? PALETTE.ink;

    this.showUnitCube = o.showUnitCube !== undefined ? Boolean(o.showUnitCube) : true;
    this.cubePositiveFill = o.cubePositiveFill ?? 'rgba(234, 179, 8, 0.16)';
    this.cubePositiveStroke = o.cubePositiveStroke ?? 'rgba(234, 179, 8, 0.78)';
    this.cubeNegativeFill = o.cubeNegativeFill ?? 'rgba(96, 165, 250, 0.16)';
    this.cubeNegativeStroke = o.cubeNegativeStroke ?? 'rgba(96, 165, 250, 0.78)';

    this.showReferenceCube = o.showReferenceCube !== undefined ? Boolean(o.showReferenceCube) : true;
    this.referenceCubeColor = o.referenceCubeColor ?? PALETTE.inkDim;

    this.showGridLattice = o.showGridLattice !== undefined ? Boolean(o.showGridLattice) : true;
    this.latticeRange = normalizeRange2(o.latticeRange ?? [-1, 1], 'LinearTransform3D.latticeRange');
    this.latticeSubdivisions = assertIntAtLeast(o.latticeSubdivisions ?? 4, 1, 'LinearTransform3D.latticeSubdivisions');
    this.latticeColor = o.latticeColor ?? 'rgba(161, 161, 170, 0.28)';

    this.vectors = [];
    if (Array.isArray(o.vectors)) {
      for (let i = 0; i < o.vectors.length; i++) {
        const spec = o.vectors[i];
        if (!spec || typeof spec !== 'object') {
          throw new TypeError(`LinearTransform3D.vectors[${i}] must be an object`);
        }
        this.vectors.push({
          vector: normalizeVec3(spec.vector ?? spec.end, `LinearTransform3D.vectors[${i}].vector`),
          color: spec.color ?? PALETTE.inkPure,
          label: spec.label !== undefined && spec.label !== null ? normalizeNfc(String(spec.label)) : null,
          strokeWidth: spec.strokeWidth !== undefined ? assertPositiveFinite(spec.strokeWidth, `vectors[${i}].strokeWidth`) : 2.6,
        });
      }
    }

    this.visible = o.visible !== false;
    this.opacity = o.opacity !== undefined ? clamp(assertFinite(o.opacity, 'LinearTransform3D.opacity'), 0, 1) : 1;
    this.layerBias = o.layerBias !== undefined ? assertFinite(o.layerBias, 'LinearTransform3D.layerBias') : 0;

    this._initialState = null;
  }

  getComposedMatrix(stageCount = null) {
    if (!Array.isArray(this.matrices) || this.matrices.length === 0) {
      return normalizeMatrix3x3(this.matrix);
    }
    const count = stageCount === null
      ? this.matrices.length
      : Math.max(0, Math.min(this.matrices.length, Math.floor(stageCount)));
    let acc = IDENTITY_3X3.map((r) => [...r]);
    for (let i = 0; i < count; i++) {
      acc = mat3Mul(this.matrices[i], acc);
    }
    return acc;
  }

  getActiveMatrix(progress = this.progress) {
    const p = Number.isFinite(progress) ? progress : 1;
    const pc = clamp(p, 0, 1);
    if (Array.isArray(this.matrices) && this.matrices.length > 0) {
      const n = this.matrices.length;
      if (pc <= 0) return IDENTITY_3X3.map((r) => [...r]);
      if (pc >= 1) return this.getComposedMatrix(n);
      const scaled = pc * n;
      const stageIdx = Math.min(n - 1, Math.floor(scaled));
      const localP = scaled - stageIdx;
      const fromM = this.getComposedMatrix(stageIdx);
      const toM = this.getComposedMatrix(stageIdx + 1);
      return interpolateMatrix3x3(fromM, toM, localP, this.interpolation);
    }
    if (pc <= 0) return IDENTITY_3X3.map((r) => [...r]);
    if (pc >= 1) return normalizeMatrix3x3(this.matrix);
    return interpolateMatrix3x3(IDENTITY_3X3, this.matrix, pc, this.interpolation);
  }

  getDeterminant(progress = this.progress) {
    return mat3Determinant(this.getActiveMatrix(progress));
  }

  transformPoint3D(pt, progress = this.progress) {
    return mat3MulVec3(this.getActiveMatrix(progress), pt);
  }

  collectDrawItems(renderCtx, out) {
    const M = this.getActiveMatrix(this.progress);
    const maxAbsM = mat3MaxAbs(M);
    const det = maxAbsM > 0
      ? mat3Determinant([
        [M[0][0] / maxAbsM, M[0][1] / maxAbsM, M[0][2] / maxAbsM],
        [M[1][0] / maxAbsM, M[1][1] / maxAbsM, M[1][2] / maxAbsM],
        [M[2][0] / maxAbsM, M[2][1] / maxAbsM, M[2][2] / maxAbsM],
      ])
      : 0;
    const { camera, basis, t, lightDir, ambientLight, specularStrength } = renderCtx;

    // 1. Optional faint unit reference cube [0, 1]^3
    if (this.showReferenceCube) {
      const refStyle = {
        stroke: this.referenceCubeColor,
        strokeWidth: 1.1,
        lineDash: [4, 4],
        layerBias: this.layerBias - 0.02,
        opacity: this.opacity * 0.7,
      };
      for (const [ia, ib] of UNIT_CUBE_EDGES) {
        emitSubdividedSegment3D(renderCtx, out, UNIT_CUBE_VERTS[ia], UNIT_CUBE_VERTS[ib], 4, refStyle);
      }
    }

    // 2. Optional transformed 3D grid lattice
    if (this.showGridLattice) {
      const [lo, hi] = this.latticeRange;
      const coords = [];
      for (let v = Math.ceil(lo); v <= Math.floor(hi); v++) {
        coords.push(v);
      }
      if (coords.length < 2) {
        coords.push(lo, hi);
      }
      const latStyle = {
        stroke: this.latticeColor,
        strokeWidth: 1,
        layerBias: this.layerBias - 0.015,
        opacity: this.opacity,
      };
      for (const a of coords) {
        for (const b of coords) {
          emitSubdividedSegment3D(renderCtx, out, mat3MulVec3(M, [lo, a, b]), mat3MulVec3(M, [hi, a, b]), this.latticeSubdivisions, latStyle);
          emitSubdividedSegment3D(renderCtx, out, mat3MulVec3(M, [a, lo, b]), mat3MulVec3(M, [a, hi, b]), this.latticeSubdivisions, latStyle);
          emitSubdividedSegment3D(renderCtx, out, mat3MulVec3(M, [a, b, lo]), mat3MulVec3(M, [a, b, hi]), this.latticeSubdivisions, latStyle);
        }
      }
    }

    // 3. Transformed unit cube parallelepiped (6 faces + crisp edges)
    if (this.showUnitCube) {
      const cubeVerts = UNIT_CUBE_VERTS.map((v) => mat3MulVec3(M, v));
      const cubeProj = cubeVerts.map((v) => camera.project(v, t, basis));
      const baseFill = det >= 0 ? this.cubePositiveFill : this.cubeNegativeFill;
      const edgeStroke = det >= 0 ? this.cubePositiveStroke : this.cubeNegativeStroke;

      for (const face of UNIT_CUBE_FACES) {
        const p0 = cubeProj[face[0]];
        const p1 = cubeProj[face[1]];
        const p2 = cubeProj[face[2]];
        const p3 = cubeProj[face[3]];
        if (!p0.visible || !p1.visible || !p2.visible || !p3.visible) continue;

        const v0 = cubeVerts[face[0]];
        const v1 = cubeVerts[face[1]];
        const v2 = cubeVerts[face[2]];
        const rawN = vec3Cross(vec3Sub(v1, v0), vec3Sub(v2, v0));
        const nLen = Math.hypot(rawN[0], rawN[1], rawN[2]);
        const normal = nLen > 1e-12 ? [rawN[0] / nLen, rawN[1] / nLen, rawN[2] / nLen] : [0, 0, 1];
        const shaded = shadeColor3D(baseFill, normal, basis.camDir, lightDir, ambientLight, specularStrength);

        out.push({
          kind: 'face',
          pts: [p0, p1, p2, p3],
          depth: 0.25 * (p0.depth + p1.depth + p2.depth + p3.depth),
          layerBias: this.layerBias,
          fill: shaded,
          stroke: edgeStroke,
          strokeWidth: 1.4,
          opacity: this.opacity,
        });
      }
    }

    // 4. Transformed basis vectors (î amber, ĵ slate, k̂ crisp white -> strictly <= 2 chromatic accents!)
    if (this.showBasisVectors) {
      const basisSpecs = [
        { end: mat3MulVec3(M, [1, 0, 0]), color: this.basisIColor, label: this.showBasisLabels ? 'î' : null },
        { end: mat3MulVec3(M, [0, 1, 0]), color: this.basisJColor, label: this.showBasisLabels ? 'ĵ' : null },
        { end: mat3MulVec3(M, [0, 0, 1]), color: this.basisKColor, label: this.showBasisLabels ? 'k̂' : null },
      ];
      for (const spec of basisSpecs) {
        const vec = new Vector3D({
          start: [0, 0, 0],
          end: spec.end,
          color: spec.color,
          label: spec.label,
          shaftSubdivisions: 16,
          strokeWidth: 3.2,
          headLength: 0.26,
          headRadius: 0.1,
          opacity: this.opacity,
          layerBias: this.layerBias + 0.03,
        });
        vec.collectDrawItems(renderCtx, out);
      }
    }

    // 5. Custom transformed 3D vectors
    for (const vSpec of this.vectors) {
      const vec = new Vector3D({
        start: [0, 0, 0],
        end: mat3MulVec3(M, vSpec.vector),
        color: vSpec.color,
        label: vSpec.label,
        shaftSubdivisions: 16,
        strokeWidth: vSpec.strokeWidth,
        headLength: 0.24,
        headRadius: 0.09,
        opacity: this.opacity,
        layerBias: this.layerBias + 0.035,
      });
      vec.collectDrawItems(renderCtx, out);
    }
  }

  snapshotState() {
    return {
      allowSingular: this.allowSingular,
      matrix: this.matrix.map((r) => [...r]),
      matrices: this.matrices ? this.matrices.map((m) => m.map((r) => [...r])) : null,
      progress: this.progress,
      interpolation: this.interpolation,
      showBasisVectors: this.showBasisVectors,
      showBasisLabels: this.showBasisLabels,
      basisIColor: this.basisIColor,
      basisJColor: this.basisJColor,
      basisKColor: this.basisKColor,
      showUnitCube: this.showUnitCube,
      cubePositiveFill: this.cubePositiveFill,
      cubePositiveStroke: this.cubePositiveStroke,
      cubeNegativeFill: this.cubeNegativeFill,
      cubeNegativeStroke: this.cubeNegativeStroke,
      showReferenceCube: this.showReferenceCube,
      referenceCubeColor: this.referenceCubeColor,
      showGridLattice: this.showGridLattice,
      latticeRange: [...this.latticeRange],
      latticeSubdivisions: this.latticeSubdivisions,
      latticeColor: this.latticeColor,
      vectors: this.vectors.map((v) => ({
        ...v,
        vector: [...v.vector],
      })),
      visible: this.visible,
      opacity: this.opacity,
      layerBias: this.layerBias,
    };
  }

  restoreSnapshot(snap) {
    if (!snap) return this;
    this.allowSingular = snap.allowSingular;
    this.matrix = snap.matrix.map((r) => [...r]);
    this.matrices = snap.matrices ? snap.matrices.map((m) => m.map((r) => [...r])) : null;
    this.progress = snap.progress;
    this.interpolation = snap.interpolation;
    this.showBasisVectors = snap.showBasisVectors;
    this.showBasisLabels = snap.showBasisLabels;
    this.basisIColor = snap.basisIColor;
    this.basisJColor = snap.basisJColor;
    this.basisKColor = snap.basisKColor;
    this.showUnitCube = snap.showUnitCube;
    this.cubePositiveFill = snap.cubePositiveFill;
    this.cubePositiveStroke = snap.cubePositiveStroke;
    this.cubeNegativeFill = snap.cubeNegativeFill;
    this.cubeNegativeStroke = snap.cubeNegativeStroke;
    this.showReferenceCube = snap.showReferenceCube;
    this.referenceCubeColor = snap.referenceCubeColor;
    this.showGridLattice = snap.showGridLattice;
    this.latticeRange = [...snap.latticeRange];
    this.latticeSubdivisions = snap.latticeSubdivisions;
    this.latticeColor = snap.latticeColor;
    this.vectors = Array.isArray(snap.vectors)
      ? snap.vectors.map((v) => ({ ...v, vector: [...v.vector] }))
      : [];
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

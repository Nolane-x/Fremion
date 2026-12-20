/**
 * Pure Canvas2D Indexed 3D Mesh & Material Engine (Wave 9 Milestone 4 / ADR-040)
 *
 * - 100% browser-safe pure JS ESM (ZERO WebGL / ZERO Three.js / ZERO node:*).
 * - Material3D with 6 shaders ('flat', 'lambert', 'phong', 'toon', 'fresnel', 'wireframe')
 *   and 4 deterministic procedural UV textures ('checker', 'stripes', 'grid', 'noise').
 * - Indexed Mesh3D compatible with Viewport3D.add3D(...) via collectDrawItems(renderCtx, out)
 *   with pre-allocated Float64Array scratch buffers for < 25 ms/frame projection hot paths.
 * - Exact Loop & Catmull-Clark subdivision surfaces (levels 1..4, maxFaces <= 12000).
 * - 2D-to-3D extrude2D (ear-clipping concave polygons + optional bevel) & revolve2D (pole welding).
 * - Deterministic deform(), Mesh3D.interpolate(), and seek-invariant morph3D().
 * - Built-in parametric factories (box, sphere, cylinder, cone, torus) & pure-JS Wavefront .obj parser.
 */

import { PALETTE } from '../core/palette.js';
import { clamp, lerp } from '../core/easing.js';
import { deriveSeed } from '../core/prng.js';
import {
  normalizeVec3,
  vec3Normalize,
  parseCssColor3D,
} from './camera-3d.js';
import { flattenPathToPolylines } from './contour-morph.js';

export const MATERIAL_SHADERS = Object.freeze([
  'flat',
  'lambert',
  'phong',
  'toon',
  'fresnel',
  'wireframe',
]);

export const PROCEDURAL_TEXTURES = Object.freeze([
  'checker',
  'stripes',
  'grid',
  'noise',
]);

const VALID_SHADERS = new Set(MATERIAL_SHADERS);
const VALID_TEXTURES = new Set(PROCEDURAL_TEXTURES);
const VALID_SUBDIV_SCHEMES = new Set(['loop', 'catmull-clark']);
const VALID_REVOLVE_AXES = new Set(['x', 'y', 'z']);

const MAX_SUBDIV_LEVELS = 4;
const MAX_SUBDIV_FACES = 12000;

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

function assertIntRange(val, min, max, label) {
  if (typeof val !== 'number' || !Number.isInteger(val) || val < min || val > max) {
    throw new RangeError(`${label} must be an integer in [${min}, ${max}], got ${val}`);
  }
  return val;
}

function normalizeScale3(scale, label = 'Mesh3D.scale') {
  if (scale === undefined || scale === null) return [1, 1, 1];
  if (typeof scale === 'number') {
    const s = assertFinite(scale, label);
    return [s, s, s];
  }
  return normalizeVec3(scale, label);
}

function hash2D01(seed, ix, iy) {
  let h = (seed >>> 0) ^ Math.imul(ix | 0, 0x9e3779b1) ^ Math.imul(iy | 0, 0x85ebca6b);
  h = h >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}

function valueNoise2D(seed, x, y) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2D01(seed, ix, iy);
  const b = hash2D01(seed, ix + 1, iy);
  const c = hash2D01(seed, ix, iy + 1);
  const d = hash2D01(seed, ix + 1, iy + 1);
  const ab = a + (b - a) * ux;
  const cd = c + (d - c) * ux;
  return ab + (cd - ab) * uy;
}

function formatRgbCss(r, g, b, a) {
  const ri = r <= 0 ? 0 : (r >= 255 ? 255 : (r + 0.5) | 0);
  const gi = g <= 0 ? 0 : (g >= 255 ? 255 : (g + 0.5) | 0);
  const bi = b <= 0 ? 0 : (b >= 255 ? 255 : (b + 0.5) | 0);
  if (a >= 0.999) {
    return `rgb(${ri}, ${gi}, ${bi})`;
  }
  const ac = a <= 0 ? 0 : (a >= 1 ? 1 : a);
  return `rgba(${ri}, ${gi}, ${bi}, ${Number(ac.toFixed(4))})`;
}

function lerpCssColor(colA, colB, alpha) {
  if (colA == null && colB == null) return null;
  if (colA == null) return alpha >= 0.5 ? colB : null;
  if (colB == null) return alpha < 0.5 ? colA : null;
  const a = parseCssColor3D(colA);
  const b = parseCssColor3D(colB);
  const t = clamp(alpha, 0, 1);
  return formatRgbCss(
    lerp(a.r, b.r, t),
    lerp(a.g, b.g, t),
    lerp(a.b, b.b, t),
    lerp(a.a, b.a, t),
  );
}

// ============================================================================
// Material3D (6 Shaders + 4 Deterministic Procedural UV Textures)
// ============================================================================

export class Material3D {
  constructor(opts = {}) {
    if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('Material3D options must be a plain object');
    }
    const o = opts ?? {};

    const shader = o.shader ?? 'phong';
    if (typeof shader !== 'string' || !VALID_SHADERS.has(shader)) {
      throw new RangeError(
        `Unknown Material3D shader "${String(shader)}". Valid shaders: ${MATERIAL_SHADERS.join(', ')}`,
      );
    }
    this.shader = shader;

    const texture = o.texture ?? null;
    if (texture !== null && (typeof texture !== 'string' || !VALID_TEXTURES.has(texture))) {
      throw new RangeError(
        `Unknown Material3D texture "${String(texture)}". Valid textures: ${PROCEDURAL_TEXTURES.join(', ')}`,
      );
    }
    this.texture = texture;

    this.color = typeof o.color === 'string' && o.color.trim() ? o.color.trim() : PALETTE.inkMuted;
    this.secondaryColor = typeof o.secondaryColor === 'string' && o.secondaryColor.trim()
      ? o.secondaryColor.trim()
      : PALETTE.inkDim;
    this.emissive = typeof o.emissive === 'string' && o.emissive.trim() ? o.emissive.trim() : null;
    this.wireframeColor = typeof o.wireframeColor === 'string' && o.wireframeColor.trim()
      ? o.wireframeColor.trim()
      : PALETTE.ink;
    this.wireframeWidth = o.wireframeWidth !== undefined
      ? assertNonNegFinite(o.wireframeWidth, 'Material3D.wireframeWidth')
      : 1.0;

    const opacity = o.opacity !== undefined ? assertFinite(o.opacity, 'Material3D.opacity') : 1.0;
    if (opacity < 0 || opacity > 1) {
      throw new RangeError(`Material3D.opacity must be in [0, 1], got ${opacity}`);
    }
    this.opacity = opacity;

    const ambient = o.ambient !== undefined ? assertFinite(o.ambient, 'Material3D.ambient') : 0.22;
    if (ambient < 0 || ambient > 1) {
      throw new RangeError(`Material3D.ambient must be in [0, 1], got ${ambient}`);
    }
    this.ambient = ambient;

    this.diffuse = o.diffuse !== undefined ? assertNonNegFinite(o.diffuse, 'Material3D.diffuse') : 0.72;
    this.specular = o.specular !== undefined ? assertNonNegFinite(o.specular, 'Material3D.specular') : 0.35;
    this.shininess = o.shininess !== undefined ? assertPositiveFinite(o.shininess, 'Material3D.shininess') : 28;
    this.toonBands = o.toonBands !== undefined ? assertIntRange(o.toonBands, 2, 16, 'Material3D.toonBands') : 4;
    this.fresnelColor = typeof o.fresnelColor === 'string' && o.fresnelColor.trim()
      ? o.fresnelColor.trim()
      : PALETTE.accentSlate;
    this.fresnelPower = o.fresnelPower !== undefined
      ? assertPositiveFinite(o.fresnelPower, 'Material3D.fresnelPower')
      : 2.5;

    this.textureScale = o.textureScale !== undefined
      ? assertPositiveFinite(o.textureScale, 'Material3D.textureScale')
      : 8;
    this.textureSeed = o.textureSeed !== undefined
      ? assertFinite(o.textureSeed, 'Material3D.textureSeed')
      : 1337;

    this.doubleSided = o.doubleSided !== undefined ? Boolean(o.doubleSided) : true;
    this.showEdges = Boolean(o.showEdges ?? false);
    this.edgeColor = typeof o.edgeColor === 'string' && o.edgeColor.trim() ? o.edgeColor.trim() : null;
    this.edgeWidth = o.edgeWidth !== undefined ? assertNonNegFinite(o.edgeWidth, 'Material3D.edgeWidth') : 0.8;

    // Lazy parsed-color caches (invalidated automatically if string property changes)
    this._cacheColorStr = null;
    this._cacheColorRgb = null;
    this._cacheSecStr = null;
    this._cacheSecRgb = null;
    this._cacheEmStr = undefined;
    this._cacheEmRgb = null;
    this._cacheFresnelStr = null;
    this._cacheFresnelRgb = null;
    this._cacheNoiseSeedKey = null;
    this._cacheNoiseSeedVal = 0;
  }

  _getParsedColors() {
    if (this._cacheColorStr !== this.color) {
      this._cacheColorStr = this.color;
      this._cacheColorRgb = parseCssColor3D(this.color);
    }
    if (this._cacheSecStr !== this.secondaryColor) {
      this._cacheSecStr = this.secondaryColor;
      this._cacheSecRgb = parseCssColor3D(this.secondaryColor);
    }
    if (this._cacheEmStr !== this.emissive) {
      this._cacheEmStr = this.emissive;
      this._cacheEmRgb = this.emissive ? parseCssColor3D(this.emissive) : null;
    }
    if (this._cacheFresnelStr !== this.fresnelColor) {
      this._cacheFresnelStr = this.fresnelColor;
      this._cacheFresnelRgb = parseCssColor3D(this.fresnelColor);
    }
    return {
      base: this._cacheColorRgb,
      sec: this._cacheSecRgb,
      em: this._cacheEmRgb,
      fresnel: this._cacheFresnelRgb,
    };
  }

  /**
   * Deterministic procedural UV texture sampler returning a scalar in [0, 1].
   */
  sampleTexture(u, v) {
    if (!this.texture) return 1;
    const uu = Number.isFinite(u) ? u : 0;
    const vv = Number.isFinite(v) ? v : 0;
    const s = this.textureScale;

    if (this.texture === 'checker') {
      const ix = Math.floor(uu * s);
      const iy = Math.floor(vv * s);
      return ((ix + iy) & 1) === 0 ? 1 : 0;
    }
    if (this.texture === 'stripes') {
      const ix = Math.floor(uu * s);
      return (ix & 1) === 0 ? 1 : 0;
    }
    if (this.texture === 'grid') {
      const fu = ((uu * s) % 1 + 1) % 1;
      const fv = ((vv * s) % 1 + 1) % 1;
      const lineW = 0.1;
      return (fu < lineW || fu > 1 - lineW || fv < lineW || fv > 1 - lineW) ? 0 : 1;
    }
    if (this.texture === 'noise') {
      if (this._cacheNoiseSeedKey !== this.textureSeed) {
        this._cacheNoiseSeedKey = this.textureSeed;
        this._cacheNoiseSeedVal = deriveSeed(this.textureSeed, 'mesh3d_noise');
      }
      const baseSeed = this._cacheNoiseSeedVal;
      const oct1 = valueNoise2D(baseSeed, uu * s, vv * s);
      const oct2 = valueNoise2D(baseSeed ^ 0x9e3779b9, uu * s * 2.03 + 11.7, vv * s * 2.03 - 7.3);
      return clamp(oct1 * 0.68 + oct2 * 0.32, 0, 1);
    }
    throw new RangeError(`Unknown Material3D texture "${this.texture}"`);
  }

  /**
   * Fast zero-allocation scalar face shader evaluator.
   */
  _evaluateFaceColorScalar(nxIn, nyIn, nzIn, vx, vy, vz, lx, ly, lz, u, v, opacityMult = 1, includeMatOpacity = true) {
    const shader = this.shader;
    if (shader === 'wireframe') return null;

    const { base, sec, em, fresnel } = this._getParsedColors();
    let ar = base.r;
    let ag = base.g;
    let ab = base.b;
    let aa = base.a;

    if (this.texture) {
      const tVal = this.sampleTexture(u, v);
      ar = sec.r + (base.r - sec.r) * tVal;
      ag = sec.g + (base.g - sec.g) * tVal;
      ab = sec.b + (base.b - sec.b) * tVal;
      aa = sec.a + (base.a - sec.a) * tVal;
    }

    const alpha = clamp(aa * (includeMatOpacity ? this.opacity : 1) * opacityMult, 0, 1);
    if (alpha <= 0.001) return null;

    const emR = em ? em.r : 0;
    const emG = em ? em.g : 0;
    const emB = em ? em.b : 0;

    if (shader === 'flat') {
      return formatRgbCss(ar + emR, ag + emG, ab + emB, alpha);
    }

    let nx = nxIn;
    let ny = nyIn;
    let nz = nzIn;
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

    let ndotv = nx * vx + ny * vy + nz * vz;
    if (this.doubleSided && ndotv < 0) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
      ndotv = -ndotv;
    }
    ndotv = clamp(ndotv, 0, 1);
    const ndotl = Math.max(0, nx * lx + ny * ly + nz * lz);

    if (shader === 'lambert') {
      const intensity = clamp(this.ambient + this.diffuse * ndotl, 0, 1.35);
      return formatRgbCss(ar * intensity + emR, ag * intensity + emG, ab * intensity + emB, alpha);
    }

    if (shader === 'phong') {
      let hx = lx + vx;
      let hy = ly + vy;
      let hz = lz + vz;
      const hLen = Math.hypot(hx, hy, hz);
      let spec = 0;
      if (hLen > 1e-9 && this.specular > 0) {
        const ndoth = Math.max(0, (nx * hx + ny * hy + nz * hz) / hLen);
        spec = Math.pow(ndoth, this.shininess) * this.specular;
      }
      const intensity = clamp(this.ambient + this.diffuse * ndotl, 0, 1.35);
      const specAdd = 255 * spec;
      return formatRgbCss(
        ar * intensity + specAdd + emR,
        ag * intensity + specAdd + emG,
        ab * intensity + specAdd + emB,
        alpha,
      );
    }

    if (shader === 'toon') {
      const bands = this.toonBands;
      const q = Math.floor(clamp(ndotl, 0, 0.999999) * bands) / (bands - 1);
      const intensity = clamp(this.ambient + this.diffuse * q, 0.15, 1.2);
      let specAdd = 0;
      if (this.specular > 0) {
        let hx = lx + vx;
        let hy = ly + vy;
        let hz = lz + vz;
        const hLen = Math.hypot(hx, hy, hz);
        if (hLen > 1e-9) {
          const ndoth = (nx * hx + ny * hy + nz * hz) / hLen;
          if (ndoth > 0.94) {
            specAdd = 255 * this.specular * 0.75;
          }
        }
      }
      return formatRgbCss(
        ar * intensity + specAdd + emR,
        ag * intensity + specAdd + emG,
        ab * intensity + specAdd + emB,
        alpha,
      );
    }

    if (shader === 'fresnel') {
      const baseIntensity = clamp(this.ambient + this.diffuse * 0.45 * ndotl, 0.12, 0.9);
      const rim = Math.pow(clamp(1 - ndotv, 0, 1), this.fresnelPower);
      const r = ar * baseIntensity * (1 - rim * 0.45) + fresnel.r * rim * 1.15 + emR;
      const g = ag * baseIntensity * (1 - rim * 0.45) + fresnel.g * rim * 1.15 + emG;
      const b = ab * baseIntensity * (1 - rim * 0.45) + fresnel.b * rim * 1.15 + emB;
      return formatRgbCss(r, g, b, alpha);
    }

    throw new RangeError(`Unknown Material3D shader "${shader}"`);
  }

  /**
   * Public shader evaluation API for a face.
   * Returns CSS color string (or `null` for `'wireframe'`).
   */
  evaluateFaceColor(normal, viewDir, lightDir, uvCenter = null, opts = {}) {
    if (!VALID_SHADERS.has(this.shader)) {
      throw new RangeError(`Unknown Material3D shader "${String(this.shader)}"`);
    }
    const n = normalizeVec3(normal, 'evaluateFaceColor.normal');
    const vRaw = normalizeVec3(viewDir, 'evaluateFaceColor.viewDir');
    const lRaw = normalizeVec3(lightDir, 'evaluateFaceColor.lightDir');
    const vLen = Math.hypot(vRaw[0], vRaw[1], vRaw[2]);
    const vx = vLen > 1e-12 ? vRaw[0] / vLen : 0;
    const vy = vLen > 1e-12 ? vRaw[1] / vLen : 0;
    const vz = vLen > 1e-12 ? vRaw[2] / vLen : 1;
    const lLen = Math.hypot(lRaw[0], lRaw[1], lRaw[2]);
    const lx = lLen > 1e-12 ? lRaw[0] / lLen : 0;
    const ly = lLen > 1e-12 ? lRaw[1] / lLen : 0;
    const lz = lLen > 1e-12 ? lRaw[2] / lLen : 1;
    const u = Array.isArray(uvCenter) && Number.isFinite(uvCenter[0]) ? uvCenter[0] : 0;
    const vv = Array.isArray(uvCenter) && Number.isFinite(uvCenter[1]) ? uvCenter[1] : 0;
    const op = opts && typeof opts === 'object' && opts.opacity !== undefined
      ? clamp(assertFinite(opts.opacity, 'evaluateFaceColor.opacity'), 0, 1)
      : 1;
    return this._evaluateFaceColorScalar(n[0], n[1], n[2], vx, vy, vz, lx, ly, lz, u, vv, op);
  }

  snapshotState() {
    return {
      shader: this.shader,
      color: this.color,
      secondaryColor: this.secondaryColor,
      emissive: this.emissive,
      wireframeColor: this.wireframeColor,
      wireframeWidth: this.wireframeWidth,
      opacity: this.opacity,
      ambient: this.ambient,
      diffuse: this.diffuse,
      specular: this.specular,
      shininess: this.shininess,
      toonBands: this.toonBands,
      fresnelColor: this.fresnelColor,
      fresnelPower: this.fresnelPower,
      texture: this.texture,
      textureScale: this.textureScale,
      textureSeed: this.textureSeed,
      doubleSided: this.doubleSided,
      showEdges: this.showEdges,
      edgeColor: this.edgeColor,
      edgeWidth: this.edgeWidth,
    };
  }

  restoreSnapshot(snap) {
    if (!snap || typeof snap !== 'object') {
      throw new TypeError('Material3D.restoreSnapshot requires a snapshot object');
    }
    this.shader = snap.shader;
    this.color = snap.color;
    this.secondaryColor = snap.secondaryColor;
    this.emissive = snap.emissive;
    this.wireframeColor = snap.wireframeColor;
    this.wireframeWidth = snap.wireframeWidth;
    this.opacity = snap.opacity;
    this.ambient = snap.ambient;
    this.diffuse = snap.diffuse;
    this.specular = snap.specular;
    this.shininess = snap.shininess;
    this.toonBands = snap.toonBands;
    this.fresnelColor = snap.fresnelColor;
    this.fresnelPower = snap.fresnelPower;
    this.texture = snap.texture;
    this.textureScale = snap.textureScale;
    this.textureSeed = snap.textureSeed;
    this.doubleSided = snap.doubleSided;
    this.showEdges = snap.showEdges;
    this.edgeColor = snap.edgeColor;
    this.edgeWidth = snap.edgeWidth;
    return this;
  }

  copy() {
    return new Material3D(this.snapshotState());
  }
}

// ============================================================================
// Internal Topology, Subdivision & Ray-Triangle Helpers
// ============================================================================

function normalizeVerticesFlat(input, label = 'Mesh3D.vertices') {
  if (input instanceof Float64Array || input instanceof Float32Array) {
    if (input.length < 9 || input.length % 3 !== 0) {
      throw new RangeError(`${label} typed array must have length >= 9 and divisible by 3, got ${input.length}`);
    }
    const out = new Float64Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const val = input[i];
      if (!Number.isFinite(val)) {
        throw new RangeError(`${label}[${i}] must be a finite number, got ${val}`);
      }
      out[i] = normZero(val);
    }
    return out;
  }
  if (!Array.isArray(input) || input.length < 3) {
    throw new TypeError(`${label} must be a Float64Array or array of >= 3 3D points`);
  }
  const n = input.length;
  const out = new Float64Array(n * 3);
  for (let i = 0; i < n; i++) {
    const p = normalizeVec3(input[i], `${label}[${i}]`);
    out[i * 3] = p[0];
    out[i * 3 + 1] = p[1];
    out[i * 3 + 2] = p[2];
  }
  return out;
}

function normalizeFaces(faces, vertexCount, label = 'Mesh3D.faces') {
  if (!Array.isArray(faces) || faces.length === 0) {
    throw new TypeError(`${label} must be a non-empty array of face index arrays`);
  }
  const out = new Array(faces.length);
  for (let fi = 0; fi < faces.length; fi++) {
    const face = faces[fi];
    if (!Array.isArray(face) || face.length < 3) {
      throw new RangeError(`${label}[${fi}] must be an array of >= 3 vertex indices`);
    }
    const copy = new Array(face.length);
    for (let k = 0; k < face.length; k++) {
      const idx = face[k];
      if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= vertexCount) {
        throw new RangeError(`${label}[${fi}][${k}] index ${idx} out of bounds [0, ${vertexCount - 1}]`);
      }
      for (let prev = 0; prev < k; prev++) {
        if (copy[prev] === idx) {
          throw new RangeError(`${label}[${fi}] contains duplicate vertex index ${idx}`);
        }
      }
      copy[k] = idx;
    }
    out[fi] = copy;
  }
  return out;
}

function normalizeUvsFlat(uvs, vertexCount, label = 'Mesh3D.uvs') {
  if (uvs === null || uvs === undefined) return null;
  if (uvs instanceof Float64Array || uvs instanceof Float32Array) {
    if (uvs.length !== vertexCount * 2) {
      throw new RangeError(`${label} typed array length (${uvs.length}) must equal vertexCount * 2 (${vertexCount * 2})`);
    }
    const out = new Float64Array(uvs.length);
    for (let i = 0; i < uvs.length; i++) {
      const v = uvs[i];
      if (!Number.isFinite(v)) {
        throw new RangeError(`${label}[${i}] must be a finite number, got ${v}`);
      }
      out[i] = normZero(v);
    }
    return out;
  }
  if (!Array.isArray(uvs) || uvs.length !== vertexCount) {
    throw new RangeError(`${label} length (${Array.isArray(uvs) ? uvs.length : typeof uvs}) must equal vertexCount (${vertexCount})`);
  }
  const out = new Float64Array(vertexCount * 2);
  for (let i = 0; i < vertexCount; i++) {
    const uv = uvs[i];
    let u;
    let v;
    if (Array.isArray(uv) && uv.length >= 2) {
      u = uv[0];
      v = uv[1];
    } else if (uv && typeof uv === 'object') {
      u = uv.u ?? uv.x;
      v = uv.v ?? uv.y;
    } else {
      throw new TypeError(`${label}[${i}] must be [u, v] or { u, v }`);
    }
    out[i * 2] = assertFinite(u, `${label}[${i}][0]`);
    out[i * 2 + 1] = assertFinite(v, `${label}[${i}][1]`);
  }
  return out;
}

function edgeKey(a, b) {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

function subdivideLoopOnce(verts, faces, uvs, maxFaces) {
  // Triangulate input faces first
  const tris = [];
  for (let fi = 0; fi < faces.length; fi++) {
    const f = faces[fi];
    for (let k = 1; k < f.length - 1; k++) {
      tris.push([f[0], f[k], f[k + 1]]);
    }
  }

  const nextFaceCount = tris.length * 4;
  if (nextFaceCount > maxFaces) {
    throw new RangeError(
      `Loop subdivision would produce ${nextFaceCount} faces, exceeding maxFaces (${maxFaces})`,
    );
  }

  const origCount = verts.length / 3;
  const edgeMap = new Map();
  const vertNeighbors = Array.from({ length: origCount }, () => new Set());

  const registerEdge = (a, b, opp) => {
    const key = edgeKey(a, b);
    let rec = edgeMap.get(key);
    if (!rec) {
      rec = { a: Math.min(a, b), b: Math.max(a, b), opps: [], oddIdx: -1 };
      edgeMap.set(key, rec);
    }
    rec.opps.push(opp);
    vertNeighbors[a].add(b);
    vertNeighbors[b].add(a);
  };

  for (let ti = 0; ti < tris.length; ti++) {
    const [v0, v1, v2] = tris[ti];
    registerEdge(v0, v1, v2);
    registerEdge(v1, v2, v0);
    registerEdge(v2, v0, v1);
  }

  const edgeCount = edgeMap.size;
  const newVertCount = origCount + edgeCount;
  const outVerts = new Float64Array(newVertCount * 3);
  const outUvs = uvs ? new Float64Array(newVertCount * 2) : null;

  // Identify boundary edges & boundary neighbors per vertex
  const boundaryNeighbors = Array.from({ length: origCount }, () => []);
  let nextIdx = origCount;
  for (const rec of edgeMap.values()) {
    rec.oddIdx = nextIdx++;
    const a3 = rec.a * 3;
    const b3 = rec.b * 3;
    const o3 = rec.oddIdx * 3;

    if (rec.opps.length === 2) {
      const c3 = rec.opps[0] * 3;
      const d3 = rec.opps[1] * 3;
      outVerts[o3] = 0.375 * (verts[a3] + verts[b3]) + 0.125 * (verts[c3] + verts[d3]);
      outVerts[o3 + 1] = 0.375 * (verts[a3 + 1] + verts[b3 + 1]) + 0.125 * (verts[c3 + 1] + verts[d3 + 1]);
      outVerts[o3 + 2] = 0.375 * (verts[a3 + 2] + verts[b3 + 2]) + 0.125 * (verts[c3 + 2] + verts[d3 + 2]);
    } else {
      outVerts[o3] = 0.5 * (verts[a3] + verts[b3]);
      outVerts[o3 + 1] = 0.5 * (verts[a3 + 1] + verts[b3 + 1]);
      outVerts[o3 + 2] = 0.5 * (verts[a3 + 2] + verts[b3 + 2]);
      if (rec.opps.length === 1) {
        boundaryNeighbors[rec.a].push(rec.b);
        boundaryNeighbors[rec.b].push(rec.a);
      }
    }

    if (outUvs) {
      const a2 = rec.a * 2;
      const b2 = rec.b * 2;
      const o2 = rec.oddIdx * 2;
      outUvs[o2] = 0.5 * (uvs[a2] + uvs[b2]);
      outUvs[o2 + 1] = 0.5 * (uvs[a2 + 1] + uvs[b2 + 1]);
    }
  }

  // Update even vertices using exact Loop weights
  for (let vi = 0; vi < origCount; vi++) {
    const v3 = vi * 3;
    const bNbs = boundaryNeighbors[vi];
    if (bNbs.length >= 2) {
      const kCount = bNbs.length;
      let bx = 0;
      let by = 0;
      let bz = 0;
      for (let k = 0; k < kCount; k++) {
        const nb3 = bNbs[k] * 3;
        bx += verts[nb3];
        by += verts[nb3 + 1];
        bz += verts[nb3 + 2];
      }
      const w = 0.25 / kCount;
      outVerts[v3] = 0.75 * verts[v3] + w * bx;
      outVerts[v3 + 1] = 0.75 * verts[v3 + 1] + w * by;
      outVerts[v3 + 2] = 0.75 * verts[v3 + 2] + w * bz;
    } else {
      const nbs = vertNeighbors[vi];
      const n = nbs.size;
      if (n === 0) {
        outVerts[v3] = verts[v3];
        outVerts[v3 + 1] = verts[v3 + 1];
        outVerts[v3 + 2] = verts[v3 + 2];
      } else {
        const c = 0.375 + 0.25 * Math.cos((2 * Math.PI) / n);
        const beta = (1 / n) * (0.625 - c * c);
        const selfW = 1 - n * beta;
        let sx = 0;
        let sy = 0;
        let sz = 0;
        for (const nb of nbs) {
          const nb3 = nb * 3;
          sx += verts[nb3];
          sy += verts[nb3 + 1];
          sz += verts[nb3 + 2];
        }
        outVerts[v3] = selfW * verts[v3] + beta * sx;
        outVerts[v3 + 1] = selfW * verts[v3 + 1] + beta * sy;
        outVerts[v3 + 2] = selfW * verts[v3 + 2] + beta * sz;
      }
    }
    if (outUvs) {
      outUvs[vi * 2] = uvs[vi * 2];
      outUvs[vi * 2 + 1] = uvs[vi * 2 + 1];
    }
  }

  const outFaces = new Array(nextFaceCount);
  let outFi = 0;
  for (let ti = 0; ti < tris.length; ti++) {
    const [v0, v1, v2] = tris[ti];
    const e01 = edgeMap.get(edgeKey(v0, v1)).oddIdx;
    const e12 = edgeMap.get(edgeKey(v1, v2)).oddIdx;
    const e20 = edgeMap.get(edgeKey(v2, v0)).oddIdx;
    outFaces[outFi++] = [v0, e01, e20];
    outFaces[outFi++] = [v1, e12, e01];
    outFaces[outFi++] = [v2, e20, e12];
    outFaces[outFi++] = [e01, e12, e20];
  }

  return { verts: outVerts, faces: outFaces, uvs: outUvs };
}

function subdivideCatmullClarkOnce(verts, faces, uvs, maxFaces) {
  let nextFaceCount = 0;
  for (let fi = 0; fi < faces.length; fi++) {
    nextFaceCount += faces[fi].length;
  }
  if (nextFaceCount > maxFaces) {
    throw new RangeError(
      `Catmull-Clark subdivision would produce ${nextFaceCount} faces, exceeding maxFaces (${maxFaces})`,
    );
  }

  const origCount = verts.length / 3;
  const faceCount = faces.length;
  const edgeMap = new Map();
  const vertFaces = Array.from({ length: origCount }, () => []);
  const vertEdges = Array.from({ length: origCount }, () => []);

  for (let fi = 0; fi < faceCount; fi++) {
    const f = faces[fi];
    const m = f.length;
    for (let k = 0; k < m; k++) {
      const a = f[k];
      const b = f[(k + 1) % m];
      vertFaces[a].push(fi);
      const key = edgeKey(a, b);
      let rec = edgeMap.get(key);
      if (!rec) {
        rec = { a: Math.min(a, b), b: Math.max(a, b), faces: [], edgeVertIdx: -1 };
        edgeMap.set(key, rec);
        vertEdges[rec.a].push(rec);
        vertEdges[rec.b].push(rec);
      }
      rec.faces.push(fi);
    }
  }

  const edgeCount = edgeMap.size;
  const newVertCount = origCount + faceCount + edgeCount;
  const outVerts = new Float64Array(newVertCount * 3);
  const outUvs = uvs ? new Float64Array(newVertCount * 2) : null;

  // 1. Face points at indices [origCount .. origCount + faceCount - 1]
  for (let fi = 0; fi < faceCount; fi++) {
    const f = faces[fi];
    const m = f.length;
    const invM = 1 / m;
    let fx = 0;
    let fy = 0;
    let fz = 0;
    let fu = 0;
    let fv = 0;
    for (let k = 0; k < m; k++) {
      const idx = f[k];
      fx += verts[idx * 3];
      fy += verts[idx * 3 + 1];
      fz += verts[idx * 3 + 2];
      if (uvs) {
        fu += uvs[idx * 2];
        fv += uvs[idx * 2 + 1];
      }
    }
    const fpIdx = origCount + fi;
    outVerts[fpIdx * 3] = fx * invM;
    outVerts[fpIdx * 3 + 1] = fy * invM;
    outVerts[fpIdx * 3 + 2] = fz * invM;
    if (outUvs) {
      outUvs[fpIdx * 2] = fu * invM;
      outUvs[fpIdx * 2 + 1] = fv * invM;
    }
  }

  // 2. Edge points at indices [origCount + faceCount .. newVertCount - 1]
  let nextEdgeIdx = origCount + faceCount;
  for (const rec of edgeMap.values()) {
    rec.edgeVertIdx = nextEdgeIdx++;
    const a3 = rec.a * 3;
    const b3 = rec.b * 3;
    const e3 = rec.edgeVertIdx * 3;

    if (rec.faces.length === 2) {
      const f0 = (origCount + rec.faces[0]) * 3;
      const f1 = (origCount + rec.faces[1]) * 3;
      outVerts[e3] = 0.25 * (verts[a3] + verts[b3] + outVerts[f0] + outVerts[f1]);
      outVerts[e3 + 1] = 0.25 * (verts[a3 + 1] + verts[b3 + 1] + outVerts[f0 + 1] + outVerts[f1 + 1]);
      outVerts[e3 + 2] = 0.25 * (verts[a3 + 2] + verts[b3 + 2] + outVerts[f0 + 2] + outVerts[f1 + 2]);
      if (outUvs) {
        const a2 = rec.a * 2;
        const b2 = rec.b * 2;
        const uf0 = (origCount + rec.faces[0]) * 2;
        const uf1 = (origCount + rec.faces[1]) * 2;
        const e2 = rec.edgeVertIdx * 2;
        outUvs[e2] = 0.25 * (uvs[a2] + uvs[b2] + outUvs[uf0] + outUvs[uf1]);
        outUvs[e2 + 1] = 0.25 * (uvs[a2 + 1] + uvs[b2 + 1] + outUvs[uf0 + 1] + outUvs[uf1 + 1]);
      }
    } else {
      outVerts[e3] = 0.5 * (verts[a3] + verts[b3]);
      outVerts[e3 + 1] = 0.5 * (verts[a3 + 1] + verts[b3 + 1]);
      outVerts[e3 + 2] = 0.5 * (verts[a3 + 2] + verts[b3 + 2]);
      if (outUvs) {
        const a2 = rec.a * 2;
        const b2 = rec.b * 2;
        const e2 = rec.edgeVertIdx * 2;
        outUvs[e2] = 0.5 * (uvs[a2] + uvs[b2]);
        outUvs[e2 + 1] = 0.5 * (uvs[a2 + 1] + uvs[b2 + 1]);
      }
    }
  }

  // 3. Updated original vertices [0 .. origCount - 1]
  for (let vi = 0; vi < origCount; vi++) {
    const v3 = vi * 3;
    const incEdges = vertEdges[vi];
    const incFaces = vertFaces[vi];

    const boundaryNbs = [];
    for (let k = 0; k < incEdges.length; k++) {
      const rec = incEdges[k];
      if (rec.faces.length === 1) {
        boundaryNbs.push(rec.a === vi ? rec.b : rec.a);
      }
    }

    if (boundaryNbs.length >= 2) {
      const kCount = boundaryNbs.length;
      let bx = 0;
      let by = 0;
      let bz = 0;
      for (let k = 0; k < kCount; k++) {
        const nb3 = boundaryNbs[k] * 3;
        bx += verts[nb3];
        by += verts[nb3 + 1];
        bz += verts[nb3 + 2];
      }
      const w = 0.25 / kCount;
      outVerts[v3] = 0.75 * verts[v3] + w * bx;
      outVerts[v3 + 1] = 0.75 * verts[v3 + 1] + w * by;
      outVerts[v3 + 2] = 0.75 * verts[v3 + 2] + w * bz;
    } else if (incFaces.length > 0 && incEdges.length > 0) {
      const nF = incFaces.length;
      const nE = incEdges.length;
      let fax = 0;
      let fay = 0;
      let faz = 0;
      for (let k = 0; k < nF; k++) {
        const fp3 = (origCount + incFaces[k]) * 3;
        fax += outVerts[fp3];
        fay += outVerts[fp3 + 1];
        faz += outVerts[fp3 + 2];
      }
      fax /= nF;
      fay /= nF;
      faz /= nF;

      let rax = 0;
      let ray = 0;
      let raz = 0;
      for (let k = 0; k < nE; k++) {
        const rec = incEdges[k];
        const a3 = rec.a * 3;
        const b3 = rec.b * 3;
        rax += 0.5 * (verts[a3] + verts[b3]);
        ray += 0.5 * (verts[a3 + 1] + verts[b3 + 1]);
        raz += 0.5 * (verts[a3 + 2] + verts[b3 + 2]);
      }
      rax /= nE;
      ray /= nE;
      raz /= nE;

      const n = nE;
      if (n < 3) {
        outVerts[v3] = (fax + 2 * rax + verts[v3]) * 0.25;
        outVerts[v3 + 1] = (fay + 2 * ray + verts[v3 + 1]) * 0.25;
        outVerts[v3 + 2] = (faz + 2 * raz + verts[v3 + 2]) * 0.25;
      } else {
        outVerts[v3] = (fax + 2 * rax + (n - 3) * verts[v3]) / n;
        outVerts[v3 + 1] = (fay + 2 * ray + (n - 3) * verts[v3 + 1]) / n;
        outVerts[v3 + 2] = (faz + 2 * raz + (n - 3) * verts[v3 + 2]) / n;
      }
    } else {
      outVerts[v3] = verts[v3];
      outVerts[v3 + 1] = verts[v3 + 1];
      outVerts[v3 + 2] = verts[v3 + 2];
    }

    if (outUvs) {
      outUvs[vi * 2] = uvs[vi * 2];
      outUvs[vi * 2 + 1] = uvs[vi * 2 + 1];
    }
  }

  // 4. Emit all-quad subdivided faces
  const outFaces = new Array(nextFaceCount);
  let outFi = 0;
  for (let fi = 0; fi < faceCount; fi++) {
    const f = faces[fi];
    const m = f.length;
    const fpIdx = origCount + fi;
    for (let k = 0; k < m; k++) {
      const vCurr = f[k];
      const vNext = f[(k + 1) % m];
      const vPrev = f[(k - 1 + m) % m];
      const eNext = edgeMap.get(edgeKey(vCurr, vNext)).edgeVertIdx;
      const ePrev = edgeMap.get(edgeKey(vPrev, vCurr)).edgeVertIdx;
      outFaces[outFi++] = [vCurr, eNext, fpIdx, ePrev];
    }
  }

  return { verts: outVerts, faces: outFaces, uvs: outUvs };
}

function triangulateMeshFaces(faces) {
  const tris = [];
  for (let fi = 0; fi < faces.length; fi++) {
    const f = faces[fi];
    for (let k = 1; k < f.length - 1; k++) {
      tris.push([f[0], f[k], f[k + 1]]);
    }
  }
  return tris;
}

function computeCentroidFlat(verts) {
  const n = verts.length / 3;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (let i = 0; i < n; i++) {
    cx += verts[i * 3];
    cy += verts[i * 3 + 1];
    cz += verts[i * 3 + 2];
  }
  return [cx / n, cy / n, cz / n];
}

function rayIntersectTriangle(ox, oy, oz, dx, dy, dz, ax, ay, az, bx, by, bz, cx, cy, cz) {
  const e1x = bx - ax;
  const e1y = by - ay;
  const e1z = bz - az;
  const e2x = cx - ax;
  const e2y = cy - ay;
  const e2z = cz - az;
  const px = dy * e2z - dz * e2y;
  const py = dz * e2x - dx * e2z;
  const pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-10) return -1;
  const invDet = 1 / det;
  const tx = ox - ax;
  const ty = oy - ay;
  const tz = oz - az;
  const u = (tx * px + ty * py + tz * pz) * invDet;
  if (u < -1e-6 || u > 1 + 1e-6) return -1;
  const qx = ty * e1z - tz * e1y;
  const qy = tz * e1x - tx * e1z;
  const qz = tx * e1y - ty * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * invDet;
  if (v < -1e-6 || u + v > 1 + 1e-6) return -1;
  const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
  return t > 1e-8 ? t : -1;
}

function projectDirectionOntoSurface(dx, dy, dz, centerTarget, targetVerts, targetTris) {
  let bestT = -1;
  const ox = centerTarget[0];
  const oy = centerTarget[1];
  const oz = centerTarget[2];

  for (let ti = 0; ti < targetTris.length; ti++) {
    const [i0, i1, i2] = targetTris[ti];
    const t = rayIntersectTriangle(
      ox, oy, oz, dx, dy, dz,
      targetVerts[i0 * 3], targetVerts[i0 * 3 + 1], targetVerts[i0 * 3 + 2],
      targetVerts[i1 * 3], targetVerts[i1 * 3 + 1], targetVerts[i1 * 3 + 2],
      targetVerts[i2 * 3], targetVerts[i2 * 3 + 1], targetVerts[i2 * 3 + 2],
    );
    if (t > bestT) bestT = t;
  }

  if (bestT > 0) {
    return [ox + dx * bestT, oy + dy * bestT, oz + dz * bestT];
  }

  // Fallback for non-star-shaped surfaces (e.g., torus hole): nearest vertex along direction cone
  const n = targetVerts.length / 3;
  let bestIdx = 0;
  let bestDot = -Infinity;
  for (let i = 0; i < n; i++) {
    const vx = targetVerts[i * 3] - ox;
    const vy = targetVerts[i * 3 + 1] - oy;
    const vz = targetVerts[i * 3 + 2] - oz;
    const len = Math.hypot(vx, vy, vz);
    const dot = len > 1e-9 ? (vx * dx + vy * dy + vz * dz) / len : -1;
    if (dot > bestDot) {
      bestDot = dot;
      bestIdx = i;
    }
  }
  return [targetVerts[bestIdx * 3], targetVerts[bestIdx * 3 + 1], targetVerts[bestIdx * 3 + 2]];
}

function meshesHaveSameTopology(meshA, meshB) {
  if (meshA._vertices.length !== meshB._vertices.length) return false;
  if (meshA.faces.length !== meshB.faces.length) return false;
  for (let i = 0; i < meshA.faces.length; i++) {
    const fa = meshA.faces[i];
    const fb = meshB.faces[i];
    if (fa.length !== fb.length) return false;
    for (let k = 0; k < fa.length; k++) {
      if (fa[k] !== fb[k]) return false;
    }
  }
  return true;
}

function buildMorphCorrespondence(meshA, meshB) {
  if (meshesHaveSameTopology(meshA, meshB)) {
    return {
      vertsA: new Float64Array(meshA._vertices),
      vertsB: new Float64Array(meshB._vertices),
      faces: meshA.faces.map((f) => [...f]),
      uvsA: meshA._uvs ? new Float64Array(meshA._uvs) : null,
      uvsB: meshB._uvs ? new Float64Array(meshB._uvs) : null,
    };
  }

  const countA = meshA._vertices.length / 3;
  const countB = meshB._vertices.length / 3;
  const useAAsCarrier = countA >= countB;
  const carrier = useAAsCarrier ? meshA : meshB;
  const other = useAAsCarrier ? meshB : meshA;

  const cVerts = carrier._vertices;
  const oVerts = other._vertices;
  const oTris = triangulateMeshFaces(other.faces);
  const cCenter = computeCentroidFlat(cVerts);
  const oCenter = computeCentroidFlat(oVerts);

  const vCount = cVerts.length / 3;
  const mappedOtherVerts = new Float64Array(vCount * 3);

  for (let i = 0; i < vCount; i++) {
    let dx = cVerts[i * 3] - cCenter[0];
    let dy = cVerts[i * 3 + 1] - cCenter[1];
    let dz = cVerts[i * 3 + 2] - cCenter[2];
    const len = Math.hypot(dx, dy, dz);
    if (len > 1e-12) {
      dx /= len;
      dy /= len;
      dz /= len;
    } else {
      dx = 0;
      dy = 0;
      dz = 1;
    }
    const hit = projectDirectionOntoSurface(dx, dy, dz, oCenter, oVerts, oTris);
    mappedOtherVerts[i * 3] = hit[0];
    mappedOtherVerts[i * 3 + 1] = hit[1];
    mappedOtherVerts[i * 3 + 2] = hit[2];
  }

  const sharedUvs = carrier._uvs ? new Float64Array(carrier._uvs) : null;
  return {
    vertsA: useAAsCarrier ? new Float64Array(cVerts) : mappedOtherVerts,
    vertsB: useAAsCarrier ? mappedOtherVerts : new Float64Array(cVerts),
    faces: carrier.faces.map((f) => [...f]),
    uvsA: sharedUvs,
    uvsB: sharedUvs ? new Float64Array(sharedUvs) : null,
  };
}

// ============================================================================
// Mesh3D Class (Viewport3D-Compatible Indexed Mesh with Fast Scratch Buffers)
// ============================================================================

export class Mesh3D {
  constructor(opts = {}) {
    if (!opts || typeof opts !== 'object' || Array.isArray(opts)) {
      throw new TypeError('Mesh3D requires an options object with vertices and faces');
    }

    this._vertices = normalizeVerticesFlat(opts.vertices, 'Mesh3D.vertices');
    const vCount = this._vertices.length / 3;
    this.faces = normalizeFaces(opts.faces, vCount, 'Mesh3D.faces');
    this._uvs = normalizeUvsFlat(opts.uvs ?? null, vCount, 'Mesh3D.uvs');

    this.id = opts.id !== undefined && opts.id !== null ? String(opts.id) : 'mesh3d';
    this.position = opts.position !== undefined ? normalizeVec3(opts.position, 'Mesh3D.position') : [0, 0, 0];
    this.rotation = opts.rotation !== undefined ? normalizeVec3(opts.rotation, 'Mesh3D.rotation') : [0, 0, 0];
    this.scale = normalizeScale3(opts.scale, 'Mesh3D.scale');

    this.visible = opts.visible !== false;
    const opacity = opts.opacity !== undefined ? assertFinite(opts.opacity, 'Mesh3D.opacity') : 1;
    if (opacity < 0 || opacity > 1) {
      throw new RangeError(`Mesh3D.opacity must be in [0, 1], got ${opacity}`);
    }
    this.opacity = opacity;
    this.layerBias = opts.layerBias !== undefined ? assertFinite(opts.layerBias, 'Mesh3D.layerBias') : 0;
    this.cullBackfaces = Boolean(opts.cullBackfaces ?? false);
    this.meta = opts.meta && typeof opts.meta === 'object' ? { ...opts.meta } : {};

    if (opts.material instanceof Material3D) {
      this.material = opts.material;
    } else if (opts.material !== undefined && opts.material !== null) {
      if (typeof opts.material !== 'object' || Array.isArray(opts.material)) {
        throw new TypeError(
          `Mesh3D.material must be a Material3D instance or plain object, got ${Array.isArray(opts.material) ? 'Array' : typeof opts.material}`,
        );
      }
      this.material = new Material3D(opts.material);
    } else {
      const matOpts = {};
      for (const k of [
        'shader', 'color', 'secondaryColor', 'emissive', 'wireframeColor', 'wireframeWidth',
        'ambient', 'diffuse', 'specular', 'shininess', 'toonBands', 'fresnelColor',
        'fresnelPower', 'texture', 'textureScale', 'textureSeed', 'doubleSided',
        'showEdges', 'edgeColor', 'edgeWidth',
      ]) {
        if (opts[k] !== undefined) matOpts[k] = opts[k];
      }
      this.material = new Material3D(matOpts);
    }

    // Reusable typed-array scratch buffers (zero per-vertex allocation in hot projection path)
    this._bufVertCount = 0;
    this._worldVerts = null;
    this._projX = null;
    this._projY = null;
    this._projZ = null;
    this._projVis = null;
    this._ensureScratchBuffers(vCount);

    this._initialState = null;
  }

  get vertices() {
    return this._vertices;
  }

  set vertices(v) {
    const nextVerts = normalizeVerticesFlat(v, 'Mesh3D.vertices');
    const newCount = nextVerts.length / 3;
    if (Array.isArray(this.faces)) {
      for (let fi = 0; fi < this.faces.length; fi++) {
        const f = this.faces[fi];
        for (let k = 0; k < f.length; k++) {
          if (f[k] < 0 || f[k] >= newCount) {
            throw new RangeError(
              `Mesh3D.vertices count (${newCount}) invalidates face[${fi}][${k}] index ${f[k]}`,
            );
          }
        }
      }
    }
    this._vertices = nextVerts;
    if (this._uvs && this._uvs.length !== newCount * 2) {
      this._uvs = null;
    }
    this._ensureScratchBuffers(newCount);
  }

  get uvs() {
    return this._uvs;
  }

  set uvs(v) {
    this._uvs = normalizeUvsFlat(v, this.getVertexCount(), 'Mesh3D.uvs');
  }

  _ensureScratchBuffers(vCount) {
    if (this._bufVertCount === vCount && this._worldVerts) return;
    this._bufVertCount = vCount;
    this._worldVerts = new Float64Array(vCount * 3);
    this._projX = new Float64Array(vCount);
    this._projY = new Float64Array(vCount);
    this._projZ = new Float64Array(vCount);
    this._projVis = new Uint8Array(vCount);
  }

  getVertexCount() {
    return this._vertices.length / 3;
  }

  getFaceCount() {
    return this.faces.length;
  }

  getVertex(index) {
    const n = this.getVertexCount();
    if (!Number.isInteger(index) || index < 0 || index >= n) {
      throw new RangeError(`Mesh3D.getVertex index ${index} out of bounds [0, ${n - 1}]`);
    }
    const i3 = index * 3;
    return [this._vertices[i3], this._vertices[i3 + 1], this._vertices[i3 + 2]];
  }

  setVertex(index, pt) {
    const n = this.getVertexCount();
    if (!Number.isInteger(index) || index < 0 || index >= n) {
      throw new RangeError(`Mesh3D.setVertex index ${index} out of bounds [0, ${n - 1}]`);
    }
    const p = normalizeVec3(pt, `Mesh3D.setVertex(${index})`);
    const i3 = index * 3;
    this._vertices[i3] = p[0];
    this._vertices[i3 + 1] = p[1];
    this._vertices[i3 + 2] = p[2];
    return this;
  }

  getVertices() {
    const n = this.getVertexCount();
    const out = new Array(n);
    for (let i = 0; i < n; i++) {
      const i3 = i * 3;
      out[i] = [this._vertices[i3], this._vertices[i3 + 1], this._vertices[i3 + 2]];
    }
    return out;
  }

  getUv(index) {
    if (!this._uvs) return null;
    const n = this.getVertexCount();
    if (!Number.isInteger(index) || index < 0 || index >= n) {
      throw new RangeError(`Mesh3D.getUv index ${index} out of bounds [0, ${n - 1}]`);
    }
    return [this._uvs[index * 2], this._uvs[index * 2 + 1]];
  }

  getUvs() {
    if (!this._uvs) return null;
    const n = this.getVertexCount();
    const out = new Array(n);
    for (let i = 0; i < n; i++) {
      out[i] = [this._uvs[i * 2], this._uvs[i * 2 + 1]];
    }
    return out;
  }

  computeBounds3D() {
    const verts = this._vertices;
    const n = verts.length / 3;
    const [rx, ry, rz] = this.rotation;
    const [sx, sy, sz] = this.scale;
    const [px, py, pz] = this.position;

    const cx = Math.cos(rx);
    const sxr = Math.sin(rx);
    const cy = Math.cos(ry);
    const syr = Math.sin(ry);
    const cz = Math.cos(rz);
    const szr = Math.sin(rz);

    const r00 = cz * cy;
    const r01 = cz * syr * sxr - szr * cx;
    const r02 = cz * syr * cx + szr * sxr;
    const r10 = szr * cy;
    const r11 = szr * syr * sxr + cz * cx;
    const r12 = szr * syr * cx - cz * sxr;
    const r20 = -syr;
    const r21 = cy * sxr;
    const r22 = cy * cx;

    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;

    for (let i = 0; i < n; i++) {
      const i3 = i * 3;
      const lx = verts[i3] * sx;
      const ly = verts[i3 + 1] * sy;
      const lz = verts[i3 + 2] * sz;
      const wx = px + r00 * lx + r01 * ly + r02 * lz;
      const wy = py + r10 * lx + r11 * ly + r12 * lz;
      const wz = pz + r20 * lx + r21 * ly + r22 * lz;
      if (wx < minX) minX = wx;
      if (wy < minY) minY = wy;
      if (wz < minZ) minZ = wz;
      if (wx > maxX) maxX = wx;
      if (wy > maxY) maxY = wy;
      if (wz > maxZ) maxZ = wz;
    }

    return {
      min: [normZero(minX), normZero(minY), normZero(minZ)],
      max: [normZero(maxX), normZero(maxY), normZero(maxZ)],
      center: [
        normZero((minX + maxX) * 0.5),
        normZero((minY + maxY) * 0.5),
        normZero((minZ + maxZ) * 0.5),
      ],
      size: [
        normZero(maxX - minX),
        normZero(maxY - minY),
        normZero(maxZ - minZ),
      ],
    };
  }

  computeFaceNormals() {
    const verts = this._vertices;
    const out = new Array(this.faces.length);
    for (let fi = 0; fi < this.faces.length; fi++) {
      const f = this.faces[fi];
      const m = f.length;
      let nx = 0;
      let ny = 0;
      let nz = 0;
      for (let k = 0; k < m; k++) {
        const a3 = f[k] * 3;
        const b3 = f[(k + 1) % m] * 3;
        const ay = verts[a3 + 1];
        const az = verts[a3 + 2];
        const by = verts[b3 + 1];
        const bz = verts[b3 + 2];
        const ax = verts[a3];
        const bx = verts[b3];
        nx += (ay - by) * (az + bz);
        ny += (az - bz) * (ax + bx);
        nz += (ax - bx) * (ay + by);
      }
      const len = Math.hypot(nx, ny, nz);
      if (len > 1e-12) {
        out[fi] = [normZero(nx / len), normZero(ny / len), normZero(nz / len)];
      } else {
        out[fi] = [0, 0, 1];
      }
    }
    return out;
  }

  /**
   * Subdivide mesh using exact 'catmull-clark' or 'loop' scheme (immutable: returns a new Mesh3D).
   */
  subdivide({ scheme = 'catmull-clark', levels = 1, maxFaces = MAX_SUBDIV_FACES } = {}) {
    if (typeof scheme !== 'string' || !VALID_SUBDIV_SCHEMES.has(scheme)) {
      throw new RangeError(
        `Mesh3D.subdivide scheme must be 'catmull-clark' or 'loop', got "${String(scheme)}"`,
      );
    }
    const lvls = assertIntRange(levels, 1, MAX_SUBDIV_LEVELS, 'Mesh3D.subdivide.levels');
    const faceCap = assertIntRange(maxFaces, 1, MAX_SUBDIV_FACES, 'Mesh3D.subdivide.maxFaces');

    let curVerts = new Float64Array(this._vertices);
    let curFaces = this.faces.map((f) => [...f]);
    let curUvs = this._uvs ? new Float64Array(this._uvs) : null;

    for (let step = 0; step < lvls; step++) {
      const next = scheme === 'loop'
        ? subdivideLoopOnce(curVerts, curFaces, curUvs, faceCap)
        : subdivideCatmullClarkOnce(curVerts, curFaces, curUvs, faceCap);
      curVerts = next.verts;
      curFaces = next.faces;
      curUvs = next.uvs;
    }

    return new Mesh3D({
      id: this.id,
      vertices: curVerts,
      faces: curFaces,
      uvs: curUvs,
      position: [...this.position],
      rotation: [...this.rotation],
      scale: [...this.scale],
      visible: this.visible,
      opacity: this.opacity,
      layerBias: this.layerBias,
      cullBackfaces: this.cullBackfaces,
      material: this.material.copy(),
      meta: { ...this.meta },
    });
  }

  /**
   * Apply deterministic deformation fn(x, y, z, index, u, v) -> [nx, ny, nz] in place.
   */
  deformInPlace(fn) {
    if (typeof fn !== 'function') {
      throw new TypeError('Mesh3D.deformInPlace requires a function (x, y, z, index, u, v) => [nx, ny, nz]');
    }
    const verts = this._vertices;
    const uvs = this._uvs;
    const n = verts.length / 3;
    const next = new Float64Array(verts.length);

    for (let i = 0; i < n; i++) {
      const i3 = i * 3;
      const u = uvs ? uvs[i * 2] : 0;
      const v = uvs ? uvs[i * 2 + 1] : 0;
      const res = fn(verts[i3], verts[i3 + 1], verts[i3 + 2], i, u, v);
      const p = normalizeVec3(res, `Mesh3D.deform(${i})`);
      next[i3] = p[0];
      next[i3 + 1] = p[1];
      next[i3 + 2] = p[2];
    }

    this._vertices = next;
    return this;
  }

  /**
   * Apply deterministic deformation fn(x, y, z, index, u, v) -> [nx, ny, nz], returning a new Mesh3D.
   */
  deform(fn) {
    const cloned = this.copy();
    return cloned.deformInPlace(fn);
  }

  /**
   * High-performance Viewport3D draw-item collector using pre-allocated typed arrays.
   */
  collectDrawItems(renderCtx, out) {
    const mat = this.material;
    const combinedOpacity = clamp(this.opacity * (mat ? mat.opacity : 1), 0, 1);
    if (!this.visible || combinedOpacity <= 0.001) return;

    const { camera, basis, lightDir } = renderCtx;
    const verts = this._vertices;
    const uvs = this._uvs;
    const vCount = verts.length / 3;
    this._ensureScratchBuffers(vCount);

    const worldVerts = this._worldVerts;
    const projX = this._projX;
    const projY = this._projY;
    const projZ = this._projZ;
    const projVis = this._projVis;

    const [rx, ry, rz] = this.rotation;
    const [sx, sy, sz] = this.scale;
    const [px, py, pz] = this.position;

    const cx = Math.cos(rx);
    const sxr = Math.sin(rx);
    const cy = Math.cos(ry);
    const syr = Math.sin(ry);
    const cz = Math.cos(rz);
    const szr = Math.sin(rz);

    const r00 = cz * cy;
    const r01 = cz * syr * sxr - szr * cx;
    const r02 = cz * syr * cx + szr * sxr;
    const r10 = szr * cy;
    const r11 = szr * syr * sxr + cz * cx;
    const r12 = szr * syr * cx - cz * sxr;
    const r20 = -syr;
    const r21 = cy * sxr;
    const r22 = cy * cx;

    const right = basis.right;
    const up = basis.up;
    const camDir = basis.camDir;
    const camPos = basis.camPos;
    const target = basis.target;

    const rX0 = right[0];
    const rX1 = right[1];
    const rX2 = right[2];
    const uY0 = up[0];
    const uY1 = up[1];
    const uY2 = up[2];
    const dZ0 = camDir[0];
    const dZ1 = camDir[1];
    const dZ2 = camDir[2];
    const tX = target[0];
    const tY = target[1];
    const tZ = target[2];

    const camDistance = camera.distance;
    const nearClip = camera.nearClip;
    const isOrtho = camera.projection === 'orthographic';
    const focalLength = camera.focalLength;
    const zoomScale = camera.zoom * camera.scalePx;

    // 1. Transform & project all vertices in one tight zero-allocation typed-array pass
    for (let i = 0; i < vCount; i++) {
      const i3 = i * 3;
      const lx = verts[i3] * sx;
      const ly = verts[i3 + 1] * sy;
      const lz = verts[i3 + 2] * sz;

      const wx = px + r00 * lx + r01 * ly + r02 * lz;
      const wy = py + r10 * lx + r11 * ly + r12 * lz;
      const wz = pz + r20 * lx + r21 * ly + r22 * lz;

      worldVerts[i3] = wx;
      worldVerts[i3 + 1] = wy;
      worldVerts[i3 + 2] = wz;

      const relX = wx - tX;
      const relY = wy - tY;
      const relZ = wz - tZ;

      const camX = relX * rX0 + relY * rX1 + relZ * rX2;
      const camY = relX * uY0 + relY * uY1 + relZ * uY2;
      const camZ = relX * dZ0 + relY * dZ1 + relZ * dZ2;

      const camDist = camDistance - camZ;
      if (camDist > nearClip) {
        const s = (isOrtho ? 1 : (focalLength / camDist)) * zoomScale;
        projX[i] = camX * s;
        projY[i] = -camY * s;
        projZ[i] = camDist;
        projVis[i] = 1;
      } else {
        projVis[i] = 0;
      }
    }

    const isWire = mat.shader === 'wireframe';
    const wireStroke = isWire
      ? (mat.wireframeWidth > 0 ? mat.wireframeColor : null)
      : (mat.showEdges && mat.edgeWidth > 0 ? (mat.edgeColor ?? mat.wireframeColor) : null);
    const wireW = isWire ? mat.wireframeWidth : (wireStroke ? mat.edgeWidth : 0);

    const lxDir = lightDir[0];
    const lyDir = lightDir[1];
    const lzDir = lightDir[2];
    const camPosX = camPos[0];
    const camPosY = camPos[1];
    const camPosZ = camPos[2];
    const doCull = this.cullBackfaces || (mat && mat.doubleSided === false);
    const flipNormal = (sx * sy * sz) < 0;
    const faces = this.faces;
    const layerBias = this.layerBias;
    const needsUv = Boolean(uvs && mat.texture);

    // 2. Evaluate faces, shading & push draw items
    for (let fi = 0; fi < faces.length; fi++) {
      const f = faces[fi];
      const m = f.length;

      let visible = true;
      let depthSum = 0;
      let fcx = 0;
      let fcy = 0;
      let fcz = 0;
      let uc = 0;
      let vc = 0;

      for (let k = 0; k < m; k++) {
        const idx = f[k];
        if (projVis[idx] !== 1) {
          visible = false;
          break;
        }
        depthSum += projZ[idx];
        const i3 = idx * 3;
        fcx += worldVerts[i3];
        fcy += worldVerts[i3 + 1];
        fcz += worldVerts[i3 + 2];
        if (needsUv) {
          uc += uvs[idx * 2];
          vc += uvs[idx * 2 + 1];
        }
      }
      if (!visible) continue;

      const invM = 1 / m;
      fcx *= invM;
      fcy *= invM;
      fcz *= invM;

      // Newell's method face normal (robust for triangles, quads, and n-gons)
      let nx = 0;
      let ny = 0;
      let nz = 0;
      for (let k = 0; k < m; k++) {
        const a3 = f[k] * 3;
        const b3 = f[(k + 1) % m] * 3;
        const ax = worldVerts[a3];
        const ay = worldVerts[a3 + 1];
        const az = worldVerts[a3 + 2];
        const bx = worldVerts[b3];
        const by = worldVerts[b3 + 1];
        const bz = worldVerts[b3 + 2];
        nx += (ay - by) * (az + bz);
        ny += (az - bz) * (ax + bx);
        nz += (ax - bx) * (ay + by);
      }

      if (flipNormal) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }

      if (doCull) {
        const vxCull = isOrtho ? dZ0 : (camPosX - fcx);
        const vyCull = isOrtho ? dZ1 : (camPosY - fcy);
        const vzCull = isOrtho ? dZ2 : (camPosZ - fcz);
        if (nx * vxCull + ny * vyCull + nz * vzCull < 0) {
          continue;
        }
      }

      let fill = null;
      if (!isWire) {
        let vx = dZ0;
        let vy = dZ1;
        let vz = dZ2;
        if (!isOrtho) {
          vx = camPosX - fcx;
          vy = camPosY - fcy;
          vz = camPosZ - fcz;
          const vLen = Math.hypot(vx, vy, vz);
          if (vLen > 1e-12) {
            vx /= vLen;
            vy /= vLen;
            vz /= vLen;
          }
        }
        fill = mat._evaluateFaceColorScalar(
          nx, ny, nz,
          vx, vy, vz,
          lxDir, lyDir, lzDir,
          needsUv ? uc * invM : 0,
          needsUv ? vc * invM : 0,
          1,
          false,
        );
      }

      let pts;
      if (m === 3) {
        const i0 = f[0];
        const i1 = f[1];
        const i2 = f[2];
        pts = [
          { x: projX[i0], y: projY[i0] },
          { x: projX[i1], y: projY[i1] },
          { x: projX[i2], y: projY[i2] },
        ];
      } else if (m === 4) {
        const i0 = f[0];
        const i1 = f[1];
        const i2 = f[2];
        const i3 = f[3];
        pts = [
          { x: projX[i0], y: projY[i0] },
          { x: projX[i1], y: projY[i1] },
          { x: projX[i2], y: projY[i2] },
          { x: projX[i3], y: projY[i3] },
        ];
      } else {
        pts = new Array(m);
        for (let k = 0; k < m; k++) {
          const idx = f[k];
          pts[k] = { x: projX[idx], y: projY[idx] };
        }
      }

      out.push({
        kind: 'face',
        pts,
        depth: depthSum * invM,
        layerBias,
        fill,
        stroke: wireStroke,
        strokeWidth: wireW,
        opacity: combinedOpacity,
      });
    }
  }

  snapshotState() {
    return {
      vertices: new Float64Array(this._vertices),
      faces: this.faces.map((f) => [...f]),
      uvs: this._uvs ? new Float64Array(this._uvs) : null,
      position: [...this.position],
      rotation: [...this.rotation],
      scale: [...this.scale],
      visible: this.visible,
      opacity: this.opacity,
      layerBias: this.layerBias,
      cullBackfaces: this.cullBackfaces,
      material: this.material.snapshotState(),
    };
  }

  restoreSnapshot(snap) {
    if (!snap || typeof snap !== 'object') return this;
    this._vertices = new Float64Array(snap.vertices);
    this._ensureScratchBuffers(this._vertices.length / 3);
    this.faces = snap.faces.map((f) => [...f]);
    this._uvs = snap.uvs ? new Float64Array(snap.uvs) : null;
    this.position = [...snap.position];
    this.rotation = [...snap.rotation];
    this.scale = [...snap.scale];
    this.visible = snap.visible;
    this.opacity = snap.opacity;
    this.layerBias = snap.layerBias;
    this.cullBackfaces = snap.cullBackfaces;
    if (snap.material) {
      this.material.restoreSnapshot(snap.material);
    }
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

  copy() {
    return new Mesh3D({
      id: this.id,
      vertices: new Float64Array(this._vertices),
      faces: this.faces.map((f) => [...f]),
      uvs: this._uvs ? new Float64Array(this._uvs) : null,
      position: [...this.position],
      rotation: [...this.rotation],
      scale: [...this.scale],
      visible: this.visible,
      opacity: this.opacity,
      layerBias: this.layerBias,
      cullBackfaces: this.cullBackfaces,
      material: this.material.copy(),
      meta: { ...this.meta },
    });
  }

  /**
   * Deterministically interpolate between two Mesh3D instances at blend factor `alpha`.
   */
  static interpolate(meshA, meshB, alpha = 0.5) {
    if (!(meshA instanceof Mesh3D) || !(meshB instanceof Mesh3D)) {
      throw new TypeError('Mesh3D.interpolate requires two Mesh3D instances');
    }
    const u = assertFinite(alpha, 'Mesh3D.interpolate.alpha');
    const corr = buildMorphCorrespondence(meshA, meshB);
    const n = corr.vertsA.length;
    const outVerts = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      outVerts[i] = normZero(lerp(corr.vertsA[i], corr.vertsB[i], u));
    }

    let outUvs = null;
    if (corr.uvsA && corr.uvsB && corr.uvsA.length === corr.uvsB.length) {
      outUvs = new Float64Array(corr.uvsA.length);
      for (let i = 0; i < outUvs.length; i++) {
        outUvs[i] = normZero(lerp(corr.uvsA[i], corr.uvsB[i], u));
      }
    }

    const cu = clamp(u, 0, 1);
    const mat = cu >= 0.5 ? meshB.material.copy() : meshA.material.copy();
    mat.color = lerpCssColor(meshA.material.color, meshB.material.color, cu) ?? mat.color;
    mat.secondaryColor = lerpCssColor(meshA.material.secondaryColor, meshB.material.secondaryColor, cu) ?? mat.secondaryColor;
    mat.emissive = lerpCssColor(meshA.material.emissive, meshB.material.emissive, cu);
    mat.fresnelColor = lerpCssColor(meshA.material.fresnelColor, meshB.material.fresnelColor, cu) ?? mat.fresnelColor;
    mat.wireframeColor = lerpCssColor(meshA.material.wireframeColor, meshB.material.wireframeColor, cu) ?? mat.wireframeColor;
    mat.edgeColor = lerpCssColor(meshA.material.edgeColor, meshB.material.edgeColor, cu);
    mat.opacity = clamp(lerp(meshA.material.opacity, meshB.material.opacity, cu), 0, 1);
    mat.ambient = clamp(lerp(meshA.material.ambient, meshB.material.ambient, cu), 0, 1);
    mat.diffuse = Math.max(0, lerp(meshA.material.diffuse, meshB.material.diffuse, cu));
    mat.specular = Math.max(0, lerp(meshA.material.specular, meshB.material.specular, cu));
    mat.shininess = Math.max(1e-4, lerp(meshA.material.shininess, meshB.material.shininess, cu));
    mat.fresnelPower = Math.max(1e-4, lerp(meshA.material.fresnelPower, meshB.material.fresnelPower, cu));
    mat.wireframeWidth = Math.max(0, lerp(meshA.material.wireframeWidth, meshB.material.wireframeWidth, cu));
    mat.edgeWidth = Math.max(0, lerp(meshA.material.edgeWidth, meshB.material.edgeWidth, cu));
    mat.textureScale = Math.max(1e-4, lerp(meshA.material.textureScale, meshB.material.textureScale, cu));

    return new Mesh3D({
      id: meshA.id,
      vertices: outVerts,
      faces: corr.faces,
      uvs: outUvs,
      position: [
        lerp(meshA.position[0], meshB.position[0], u),
        lerp(meshA.position[1], meshB.position[1], u),
        lerp(meshA.position[2], meshB.position[2], u),
      ],
      rotation: [
        lerp(meshA.rotation[0], meshB.rotation[0], u),
        lerp(meshA.rotation[1], meshB.rotation[1], u),
        lerp(meshA.rotation[2], meshB.rotation[2], u),
      ],
      scale: [
        lerp(meshA.scale[0], meshB.scale[0], u),
        lerp(meshA.scale[1], meshB.scale[1], u),
        lerp(meshA.scale[2], meshB.scale[2], u),
      ],
      opacity: clamp(lerp(meshA.opacity, meshB.opacity, cu), 0, 1),
      layerBias: lerp(meshA.layerBias, meshB.layerBias, cu),
      cullBackfaces: cu >= 0.5 ? meshB.cullBackfaces : meshA.cullBackfaces,
      material: mat,
    });
  }

  static box(opts = {}) {
    return createBoxMesh(opts);
  }

  static sphere(opts = {}) {
    return createSphereMesh(opts);
  }

  static cylinder(opts = {}) {
    return createCylinderMesh(opts);
  }

  static cone(opts = {}) {
    return createConeMesh(opts);
  }

  static torus(opts = {}) {
    return createTorusMesh(opts);
  }

  static fromOBJ(objText, opts = {}) {
    return parseObjMesh(objText, opts);
  }
}

// ============================================================================
// Seek-Invariant 3D Morph Timeline Helper
// ============================================================================

export function morph3D(timeline, meshA, meshB, opts = {}) {
  if (!timeline || typeof timeline.action !== 'function') {
    throw new TypeError('morph3D requires a valid Timeline instance');
  }
  if (!(meshA instanceof Mesh3D) || !(meshB instanceof Mesh3D)) {
    throw new TypeError('morph3D requires two Mesh3D instances (meshA, meshB)');
  }
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const target = safeOpts.target instanceof Mesh3D ? safeOpts.target : meshA;

  const corr = buildMorphCorrespondence(meshA, meshB);
  const startPos = [...meshA.position];
  const endPos = [...meshB.position];
  const startRot = [...meshA.rotation];
  const endRot = [...meshB.rotation];
  const startScale = [...meshA.scale];
  const endScale = [...meshB.scale];
  const startOpacity = meshA.opacity;
  const endOpacity = meshB.opacity;
  const startLayerBias = meshA.layerBias;
  const endLayerBias = meshB.layerBias;
  const startCull = meshA.cullBackfaces;
  const endCull = meshB.cullBackfaces;
  const matA = meshA.material.snapshotState();
  const matB = meshB.material.snapshotState();

  const actionOpts = {
    target,
    at: safeOpts.at,
    duration: safeOpts.duration ?? 1.2,
    ease: safeOpts.ease ?? 'power2.inOut',
    persist: true,
    label: safeOpts.label ?? `morph3D_${target.id}`,
  };
  if (safeOpts.advance !== undefined) actionOpts.advance = safeOpts.advance;
  if (safeOpts.sfx !== undefined) actionOpts.sfx = safeOpts.sfx;

  const cachedMorphFaces = corr.faces.map((f) => [...f]);
  return timeline.action((eased) => {
    if (Math.abs(eased) <= 1e-15) return;
    const vLen = corr.vertsA.length;
    if (target._vertices.length !== vLen) {
      target._vertices = new Float64Array(vLen);
      target._ensureScratchBuffers(vLen / 3);
    }
    const dst = target._vertices;
    const srcA = corr.vertsA;
    const srcB = corr.vertsB;
    for (let i = 0; i < vLen; i++) {
      dst[i] = normZero(srcA[i] + (srcB[i] - srcA[i]) * eased);
    }
    target.faces = cachedMorphFaces.map((f) => [...f]);
    if (corr.uvsA && corr.uvsB) {
      if (!target._uvs || target._uvs.length !== corr.uvsA.length) {
        target._uvs = new Float64Array(corr.uvsA.length);
      }
      for (let i = 0; i < corr.uvsA.length; i++) {
        target._uvs[i] = normZero(corr.uvsA[i] + (corr.uvsB[i] - corr.uvsA[i]) * eased);
      }
    } else {
      target._uvs = null;
    }

    target.position = [
      normZero(lerp(startPos[0], endPos[0], eased)),
      normZero(lerp(startPos[1], endPos[1], eased)),
      normZero(lerp(startPos[2], endPos[2], eased)),
    ];
    target.rotation = [
      normZero(lerp(startRot[0], endRot[0], eased)),
      normZero(lerp(startRot[1], endRot[1], eased)),
      normZero(lerp(startRot[2], endRot[2], eased)),
    ];
    target.scale = [
      normZero(lerp(startScale[0], endScale[0], eased)),
      normZero(lerp(startScale[1], endScale[1], eased)),
      normZero(lerp(startScale[2], endScale[2], eased)),
    ];

    const cu = clamp(eased, 0, 1);
    const baseMat = cu >= 0.5 ? matB : matA;
    target.opacity = clamp(lerp(startOpacity, endOpacity, cu), 0, 1);
    target.layerBias = normZero(lerp(startLayerBias, endLayerBias, cu));
    target.cullBackfaces = cu >= 0.5 ? endCull : startCull;
    target.material.shader = baseMat.shader;
    target.material.texture = baseMat.texture;
    target.material.textureSeed = baseMat.textureSeed;
    target.material.toonBands = baseMat.toonBands;
    target.material.doubleSided = baseMat.doubleSided;
    target.material.showEdges = baseMat.showEdges;
    target.material.color = lerpCssColor(matA.color, matB.color, cu) ?? matA.color;
    target.material.secondaryColor = lerpCssColor(matA.secondaryColor, matB.secondaryColor, cu) ?? matA.secondaryColor;
    target.material.emissive = lerpCssColor(matA.emissive, matB.emissive, cu);
    target.material.fresnelColor = lerpCssColor(matA.fresnelColor, matB.fresnelColor, cu) ?? matA.fresnelColor;
    target.material.wireframeColor = lerpCssColor(matA.wireframeColor, matB.wireframeColor, cu) ?? matA.wireframeColor;
    target.material.edgeColor = lerpCssColor(matA.edgeColor, matB.edgeColor, cu);
    target.material.opacity = clamp(lerp(matA.opacity, matB.opacity, cu), 0, 1);
    target.material.ambient = clamp(lerp(matA.ambient, matB.ambient, cu), 0, 1);
    target.material.diffuse = Math.max(0, lerp(matA.diffuse, matB.diffuse, cu));
    target.material.specular = Math.max(0, lerp(matA.specular, matB.specular, cu));
    target.material.shininess = Math.max(1e-4, lerp(matA.shininess, matB.shininess, cu));
    target.material.fresnelPower = Math.max(1e-4, lerp(matA.fresnelPower, matB.fresnelPower, cu));
    target.material.wireframeWidth = Math.max(0, lerp(matA.wireframeWidth, matB.wireframeWidth, cu));
    target.material.edgeWidth = Math.max(0, lerp(matA.edgeWidth, matB.edgeWidth, cu));
    target.material.textureScale = Math.max(1e-4, lerp(matA.textureScale, matB.textureScale, cu));
  }, actionOpts);
}

// ============================================================================
// 2D-to-3D Extrusion (Ear-Clipping Concave Polygons + Bevel) & Revolution
// ============================================================================

function signedArea2D(pts) {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum * 0.5;
}

function pointInTriangle2D(px, py, ax, ay, bx, by, cx, cy) {
  const c1 = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
  const c2 = (cx - bx) * (py - by) - (cy - by) * (px - bx);
  const c3 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx);
  return c1 >= -1e-9 && c2 >= -1e-9 && c3 >= -1e-9;
}

/**
 * Deterministic ear-clipping triangulation for a simple CCW 2D polygon (supports concavities).
 */
function triangulatePolygon2D(pts) {
  const n = pts.length;
  if (n < 3) return [];
  if (n === 3) return [[0, 1, 2]];

  const indices = [];
  for (let i = 0; i < n; i++) indices.push(i);
  const tris = [];
  let guard = n * n + 10;

  while (indices.length > 3 && guard-- > 0) {
    const m = indices.length;
    let earFound = false;

    for (let i = 0; i < m; i++) {
      const iPrev = indices[(i - 1 + m) % m];
      const iCurr = indices[i];
      const iNext = indices[(i + 1) % m];
      const a = pts[iPrev];
      const b = pts[iCurr];
      const c = pts[iNext];
      const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      if (cross <= 1e-10) continue;

      let containsOther = false;
      for (let j = 0; j < m; j++) {
        const idx = indices[j];
        if (idx === iPrev || idx === iCurr || idx === iNext) continue;
        const p = pts[idx];
        if (pointInTriangle2D(p[0], p[1], a[0], a[1], b[0], b[1], c[0], c[1])) {
          containsOther = true;
          break;
        }
      }
      if (!containsOther) {
        tris.push([iPrev, iCurr, iNext]);
        indices.splice(i, 1);
        earFound = true;
        break;
      }
    }

    if (!earFound) {
      // Degenerate/collinear fallback: clip best positive-area corner
      let bestI = 0;
      let bestCross = -Infinity;
      for (let i = 0; i < m; i++) {
        const a = pts[indices[(i - 1 + m) % m]];
        const b = pts[indices[i]];
        const c = pts[indices[(i + 1) % m]];
        const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
        if (cross > bestCross) {
          bestCross = cross;
          bestI = i;
        }
      }
      tris.push([
        indices[(bestI - 1 + m) % m],
        indices[bestI],
        indices[(bestI + 1) % m],
      ]);
      indices.splice(bestI, 1);
    }
  }

  if (indices.length === 3) {
    tris.push([indices[0], indices[1], indices[2]]);
  }
  return tris;
}

function extract2DPolyline(input, curveSteps, closed) {
  if (!input) {
    throw new TypeError('Expected a VectorPath, SVG path string, or 2D points array');
  }
  if (Array.isArray(input) && input.length > 0 && !Array.isArray(input[0]?.[0])) {
    const pts = [];
    for (let i = 0; i < input.length; i++) {
      const p = input[i];
      let x;
      let y;
      if (Array.isArray(p) && p.length >= 2) {
        x = p[0];
        y = p[1];
      } else if (p && typeof p === 'object') {
        x = p.x;
        y = p.y;
      } else {
        throw new TypeError(`Point[${i}] must be [x, y] or { x, y }`);
      }
      pts.push([assertFinite(x, `point[${i}][0]`), assertFinite(y, `point[${i}][1]`)]);
    }
    if (closed && pts.length > 2) {
      const first = pts[0];
      const last = pts[pts.length - 1];
      if (Math.hypot(last[0] - first[0], last[1] - first[1]) < 1e-7) {
        pts.pop();
      }
    }
    return pts;
  }

  const flat = flattenPathToPolylines(input, { samplesPerSegment: curveSteps, closed });
  if (!flat.rings || flat.rings.length === 0 || flat.rings[0].length < (closed ? 3 : 2)) {
    throw new RangeError('Input path did not yield enough 2D points');
  }
  return flat.rings[0].map((p) => [normZero(p.x), normZero(p.y)]);
}

function computeInwardInsetRing(ring, insetDist) {
  const n = ring.length;
  if (insetDist <= 1e-9) return ring.map((p) => [p[0], p[1]]);
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const prev = ring[(i - 1 + n) % n];
    const curr = ring[i];
    const next = ring[(i + 1) % n];

    let e1x = curr[0] - prev[0];
    let e1y = curr[1] - prev[1];
    const l1 = Math.hypot(e1x, e1y);
    if (l1 > 1e-12) { e1x /= l1; e1y /= l1; }

    let e2x = next[0] - curr[0];
    let e2y = next[1] - curr[1];
    const l2 = Math.hypot(e2x, e2y);
    if (l2 > 1e-12) { e2x /= l2; e2y /= l2; }

    // For CCW polygon, inward normal of edge (ex, ey) is (-ey, ex)
    const n1x = -e1y;
    const n1y = e1x;
    const n2x = -e2y;
    const n2y = e2x;

    let bx = n1x + n2x;
    let by = n1y + n2y;
    const bLen = Math.hypot(bx, by);
    if (bLen > 1e-9) {
      bx /= bLen;
      by /= bLen;
      const denom = Math.max(0.35, bx * n1x + by * n1y);
      const miterLen = Math.min(insetDist / denom, insetDist * 2.5);
      out[i] = [curr[0] + bx * miterLen, curr[1] + by * miterLen];
    } else {
      out[i] = [curr[0] + n1x * insetDist, curr[1] + n1y * insetDist];
    }
  }
  return out;
}

function segmentsIntersect2D(a, b, c, d) {
  const eps = 1e-10;
  if (
    Math.max(a[0], b[0]) < Math.min(c[0], d[0]) - eps
    || Math.max(c[0], d[0]) < Math.min(a[0], b[0]) - eps
    || Math.max(a[1], b[1]) < Math.min(c[1], d[1]) - eps
    || Math.max(c[1], d[1]) < Math.min(a[1], b[1]) - eps
  ) {
    return false;
  }
  const cross = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const onSeg = (p, q, r) => (
    r[0] >= Math.min(p[0], q[0]) - eps && r[0] <= Math.max(p[0], q[0]) + eps
    && r[1] >= Math.min(p[1], q[1]) - eps && r[1] <= Math.max(p[1], q[1]) + eps
  );
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  if (((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps))
    && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))) {
    return true;
  }
  if (Math.abs(d1) <= eps && onSeg(c, d, a)) return true;
  if (Math.abs(d2) <= eps && onSeg(c, d, b)) return true;
  if (Math.abs(d3) <= eps && onSeg(a, b, c)) return true;
  if (Math.abs(d4) <= eps && onSeg(a, b, d)) return true;
  return false;
}

function isValidInsetRing(origRing, insetRing, origArea) {
  const n = origRing.length;
  const minArea = Math.max(1e-14, origArea * 1e-6);
  if (signedArea2D(insetRing) <= minArea) return false;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const ox = origRing[j][0] - origRing[i][0];
    const oy = origRing[j][1] - origRing[i][1];
    const ix = insetRing[j][0] - insetRing[i][0];
    const iy = insetRing[j][1] - insetRing[i][1];
    const oLen2 = ox * ox + oy * oy;
    if (ix * ox + iy * oy <= 1e-9 * oLen2) return false;
  }
  for (let i = 0; i < n; i++) {
    const a = insetRing[i];
    const b = insetRing[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const c = insetRing[j];
      const d = insetRing[(j + 1) % n];
      if (segmentsIntersect2D(a, b, c, d)) return false;
    }
  }
  return true;
}

/**
 * Extrude a 2D polygon or VectorPath along Z into a manifold Mesh3D with ear-clipped caps & optional bevel.
 */
export function extrude2D(pathOrPoints, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const depth = assertPositiveFinite(o.depth ?? 1.0, 'extrude2D.depth');
  const bevel = assertNonNegFinite(o.bevel ?? 0, 'extrude2D.bevel');
  const bevelSegments = assertIntRange(o.bevelSegments ?? 1, 1, 12, 'extrude2D.bevelSegments');
  const capFront = o.capFront !== false;
  const capBack = o.capBack !== false;
  const centerZ = o.centerZ !== false;
  const scale = assertPositiveFinite(o.scale ?? 0.01, 'extrude2D.scale');
  const curveSteps = assertIntRange(o.curveSteps ?? 24, 1, 128, 'extrude2D.curveSteps');

  const rawPts = extract2DPolyline(pathOrPoints, curveSteps, true);

  // Deduplicate consecutive vertices and apply scale
  const ring = [];
  for (let i = 0; i < rawPts.length; i++) {
    const px = normZero(rawPts[i][0] * scale);
    const py = normZero(rawPts[i][1] * scale);
    if (ring.length === 0 || Math.hypot(px - ring[ring.length - 1][0], py - ring[ring.length - 1][1]) > 1e-7) {
      ring.push([px, py]);
    }
  }
  if (ring.length > 2 && Math.hypot(ring[0][0] - ring[ring.length - 1][0], ring[0][1] - ring[ring.length - 1][1]) < 1e-7) {
    ring.pop();
  }
  if (ring.length < 3) {
    throw new RangeError(`extrude2D requires at least 3 distinct 2D polygon vertices, got ${ring.length}`);
  }

  const area = signedArea2D(ring);
  if (Math.abs(area) < 1e-10) {
    throw new RangeError('extrude2D polygon has zero area (collinear or degenerate vertices)');
  }
  if (area < 0) {
    ring.reverse();
  }

  // Bounds & perimeter for UVs
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const perim = new Float64Array(ring.length);
  let totalPerim = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x, y] = ring[i];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    perim[i] = totalPerim;
    const next = ring[(i + 1) % ring.length];
    totalPerim += Math.hypot(next[0] - x, next[1] - y);
  }
  const spanX = Math.max(1e-9, maxX - minX);
  const spanY = Math.max(1e-9, maxY - minY);
  const origArea = Math.abs(area);
  let safeBevel = Math.min(bevel, Math.min(spanX, spanY) * 0.25, depth * 0.45);
  if (safeBevel > 1e-7) {
    const bevelValid = (d) => {
      for (let s = 0; s < bevelSegments; s++) {
        const ang = (s / bevelSegments) * (Math.PI * 0.5);
        const inset = d * (1 - Math.sin(ang));
        if (inset > 1e-9 && !isValidInsetRing(ring, computeInwardInsetRing(ring, inset), origArea)) {
          return false;
        }
      }
      return true;
    };
    if (!bevelValid(safeBevel)) {
      let lo = 0;
      let hi = safeBevel;
      for (let iter = 0; iter < 24; iter++) {
        const mid = (lo + hi) * 0.5;
        if (mid <= 1e-7) {
          hi = 0;
          break;
        }
        if (bevelValid(mid)) {
          lo = mid;
        } else {
          hi = mid;
        }
      }
      safeBevel = lo > 1e-7 ? lo : 0;
    }
  }

  const zStart = centerZ ? -depth * 0.5 : 0;
  const zEnd = centerZ ? depth * 0.5 : depth;

  // Build ordered Z profile rings (back -> front)
  const rings = [];
  if (safeBevel > 1e-7) {
    for (let s = 0; s <= bevelSegments; s++) {
      const ang = (s / bevelSegments) * (Math.PI * 0.5);
      const inset = safeBevel * (1 - Math.sin(ang));
      const z = zStart - safeBevel * Math.cos(ang);
      rings.push({ pts: computeInwardInsetRing(ring, inset), z });
    }
    for (let s = 0; s <= bevelSegments; s++) {
      const ang = (s / bevelSegments) * (Math.PI * 0.5);
      const inset = safeBevel * (1 - Math.cos(ang));
      const z = zEnd + safeBevel * Math.sin(ang);
      rings.push({ pts: computeInwardInsetRing(ring, inset), z });
    }
  } else {
    rings.push({ pts: ring, z: zStart });
    rings.push({ pts: ring, z: zEnd });
  }

  const n = ring.length;
  const ringCount = rings.length;
  const vertices = new Float64Array(ringCount * n * 3);
  const uvs = new Float64Array(ringCount * n * 2);

  for (let r = 0; r < ringCount; r++) {
    const { pts, z } = rings[r];
    const vCoord = ringCount > 1 ? r / (ringCount - 1) : 0;
    for (let i = 0; i < n; i++) {
      const vi = r * n + i;
      vertices[vi * 3] = normZero(pts[i][0]);
      vertices[vi * 3 + 1] = normZero(pts[i][1]);
      vertices[vi * 3 + 2] = normZero(z);
      uvs[vi * 2] = totalPerim > 1e-9 ? perim[i] / totalPerim : i / n;
      uvs[vi * 2 + 1] = vCoord;
    }
  }

  const faces = [];
  // Side quads with outward CCW winding
  for (let r = 0; r < ringCount - 1; r++) {
    const base0 = r * n;
    const base1 = (r + 1) * n;
    for (let i = 0; i < n; i++) {
      const iNext = (i + 1) % n;
      faces.push([base0 + i, base0 + iNext, base1 + iNext, base1 + i]);
    }
  }

  // Ear-clipped front and back caps (use inset cap ring when beveled and valid)
  const capRing = safeBevel > 1e-7 && signedArea2D(rings[0].pts) > 1e-10 ? rings[0].pts : ring;
  const capTris = triangulatePolygon2D(capRing);
  if (capFront) {
    const frontOff = (ringCount - 1) * n;
    for (let t = 0; t < capTris.length; t++) {
      const [a, b, c] = capTris[t];
      faces.push([frontOff + a, frontOff + b, frontOff + c]);
    }
  }
  if (capBack) {
    for (let t = 0; t < capTris.length; t++) {
      const [a, b, c] = capTris[t];
      faces.push([a, c, b]);
    }
  }

  const {
    depth: _d,
    bevel: _b,
    bevelSegments: _bs,
    capFront: _cf,
    capBack: _cb,
    centerZ: _cz,
    scale: _sc,
    curveSteps: _cs,
    ...meshOpts
  } = o;

  return new Mesh3D({
    ...meshOpts,
    vertices,
    faces,
    uvs,
  });
}

/**
 * Revolve a 2D profile (radius, height) around an axis ('z', 'y', or 'x') into a Mesh3D lathe.
 */
export function revolve2D(profilePointsOrPath, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const segments = assertIntRange(o.segments ?? 32, 3, 256, 'revolve2D.segments');
  const angle = assertFinite(o.angle ?? Math.PI * 2, 'revolve2D.angle');
  if (Math.abs(angle) < 1e-6) {
    throw new RangeError(`revolve2D.angle must be non-zero, got ${angle}`);
  }
  const axis = o.axis ?? 'z';
  if (typeof axis !== 'string' || !VALID_REVOLVE_AXES.has(axis)) {
    throw new RangeError(`revolve2D.axis must be 'x', 'y', or 'z', got "${String(axis)}"`);
  }
  const capEnds = Boolean(o.capEnds ?? false);
  const scale = assertPositiveFinite(o.scale ?? 1, 'revolve2D.scale');
  const curveSteps = assertIntRange(o.curveSteps ?? 24, 1, 128, 'revolve2D.curveSteps');

  const rawPts = extract2DPolyline(profilePointsOrPath, curveSteps, false);
  const profile = rawPts.map(([r, h]) => [normZero(r * scale), normZero(h * scale)]);
  if (profile.length < 2) {
    throw new RangeError(`revolve2D requires at least 2 profile points, got ${profile.length}`);
  }

  const isFullTurn = Math.abs(Math.abs(angle) - Math.PI * 2) < 1e-5;
  const flipWinding = angle < 0;
  const colCount = isFullTurn ? segments : segments + 1;
  const vertList = [];
  const uvList = [];
  const ringInfo = [];

  const toAxis3D = (r, h, phi) => {
    const c = Math.cos(phi);
    const s = Math.sin(phi);
    if (axis === 'z') return [normZero(r * c), normZero(r * s), normZero(h)];
    if (axis === 'y') return [normZero(r * c), normZero(h), normZero(-r * s)];
    return [normZero(h), normZero(r * c), normZero(r * s)];
  };

  for (let row = 0; row < profile.length; row++) {
    const [r, h] = profile[row];
    const vCoord = row / (profile.length - 1);
    const isPole = Math.abs(r) <= 1e-6;
    if (isPole) {
      const idx = vertList.length;
      vertList.push(toAxis3D(0, h, 0));
      uvList.push([0.5, vCoord]);
      ringInfo.push({ isPole: true, index: idx, r: 0, h });
    } else {
      const startIdx = vertList.length;
      for (let col = 0; col < colCount; col++) {
        const uCoord = col / segments;
        const phi = uCoord * angle;
        vertList.push(toAxis3D(r, h, phi));
        uvList.push([uCoord, vCoord]);
      }
      ringInfo.push({ isPole: false, startIdx, r, h });
    }
  }

  const faces = [];
  const pushFace = (f) => {
    faces.push(flipWinding ? [...f].reverse() : f);
  };

  for (let row = 0; row < profile.length - 1; row++) {
    const rA = ringInfo[row];
    const rB = ringInfo[row + 1];
    if (rA.isPole && rB.isPole) continue;

    for (let s = 0; s < segments; s++) {
      const sNext = isFullTurn ? (s + 1) % segments : s + 1;
      if (rA.isPole) {
        const b0 = rB.startIdx + s;
        const b1 = rB.startIdx + sNext;
        pushFace([rA.index, b1, b0]);
      } else if (rB.isPole) {
        const a0 = rA.startIdx + s;
        const a1 = rA.startIdx + sNext;
        pushFace([a0, a1, rB.index]);
      } else {
        const a0 = rA.startIdx + s;
        const a1 = rA.startIdx + sNext;
        const b0 = rB.startIdx + s;
        const b1 = rB.startIdx + sNext;
        pushFace([a0, a1, b1, b0]);
      }
    }
  }

  if (capEnds) {
    const first = ringInfo[0];
    const last = ringInfo[ringInfo.length - 1];
    const isClosedProfile = Math.hypot(first.r - last.r, first.h - last.h) <= 1e-6;
    let bottomCenterIdx = -1;
    let topCenterIdx = -1;

    if (!isClosedProfile) {
      if (!first.isPole) {
        bottomCenterIdx = vertList.length;
        vertList.push(toAxis3D(0, first.h, 0));
        uvList.push([0.5, 0]);
        for (let s = 0; s < segments; s++) {
          const sNext = isFullTurn ? (s + 1) % segments : s + 1;
          pushFace([bottomCenterIdx, first.startIdx + sNext, first.startIdx + s]);
        }
      }
      if (!last.isPole) {
        topCenterIdx = vertList.length;
        vertList.push(toAxis3D(0, last.h, 0));
        uvList.push([0.5, 1]);
        for (let s = 0; s < segments; s++) {
          const sNext = isFullTurn ? (s + 1) % segments : s + 1;
          pushFace([topCenterIdx, last.startIdx + s, last.startIdx + sNext]);
        }
      }
    }

    if (!isFullTurn) {
      // Build 2D cross-section ring in (r, h) plane for start (col=0) and end (col=segments) cut planes
      const poly2D = [];
      const startVerts = [];
      const endVerts = [];
      const addSectionPt = (r, h, vStart, vEnd) => {
        if (poly2D.length > 0) {
          const prev = poly2D[poly2D.length - 1];
          const prevStart = startVerts[startVerts.length - 1];
          if (prevStart === vStart || Math.hypot(r - prev[0], h - prev[1]) <= 1e-7) return;
        }
        poly2D.push([r, h]);
        startVerts.push(vStart);
        endVerts.push(vEnd);
      };

      if (bottomCenterIdx !== -1) {
        addSectionPt(0, first.h, bottomCenterIdx, bottomCenterIdx);
      }
      for (let row = 0; row < ringInfo.length; row++) {
        const ri = ringInfo[row];
        const vs = ri.isPole ? ri.index : ri.startIdx;
        const ve = ri.isPole ? ri.index : ri.startIdx + segments;
        addSectionPt(ri.r, ri.h, vs, ve);
      }
      if (topCenterIdx !== -1) {
        addSectionPt(0, last.h, topCenterIdx, topCenterIdx);
      }
      if (
        poly2D.length > 2
        && (startVerts[0] === startVerts[startVerts.length - 1]
          || Math.hypot(poly2D[0][0] - poly2D[poly2D.length - 1][0], poly2D[0][1] - poly2D[poly2D.length - 1][1]) <= 1e-7)
      ) {
        poly2D.pop();
        startVerts.pop();
        endVerts.pop();
      }

      if (poly2D.length >= 3) {
        const area = signedArea2D(poly2D);
        if (Math.abs(area) > 1e-10) {
          if (area < 0) {
            poly2D.reverse();
            startVerts.reverse();
            endVerts.reverse();
          }
          const capTris = triangulatePolygon2D(poly2D);
          for (let t = 0; t < capTris.length; t++) {
            const [a, b, c] = capTris[t];
            // Start cut plane at phi=0 has outward normal -e_phi = e_r x e_h (CCW in (r,h))
            pushFace([startVerts[a], startVerts[b], startVerts[c]]);
            // End cut plane at phi=angle has outward normal +e_phi (CW in (r,h))
            pushFace([endVerts[a], endVerts[c], endVerts[b]]);
          }
        }
      }
    }
  }

  if (faces.length === 0) {
    throw new RangeError('revolve2D profile collapsed to zero faces (all points on revolution axis)');
  }

  const {
    segments: _seg,
    angle: _ang,
    axis: _ax,
    capEnds: _cap,
    scale: _sc,
    curveSteps: _cs,
    ...meshOpts
  } = o;

  return new Mesh3D({
    ...meshOpts,
    vertices: vertList,
    faces,
    uvs: uvList,
  });
}

// ============================================================================
// Built-In Parametric Mesh Factories (Watertight Manifolds + UVs)
// ============================================================================

export function createBoxMesh(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const width = assertPositiveFinite(o.width ?? 2, 'Mesh3D.box.width');
  const height = assertPositiveFinite(o.height ?? 2, 'Mesh3D.box.height');
  const depth = assertPositiveFinite(o.depth ?? 2, 'Mesh3D.box.depth');
  const segments = assertIntRange(o.segments ?? 1, 1, 32, 'Mesh3D.box.segments');

  const hx = width * 0.5;
  const hy = height * 0.5;
  const hz = depth * 0.5;

  // Welded watertight box grid so Catmull-Clark & Loop subdivision produce crack-free manifolds
  const vertMap = new Map();
  const vertices = [];
  const uvs = [];

  const getVert = (ix, iy, iz) => {
    const key = `${ix},${iy},${iz}`;
    if (vertMap.has(key)) return vertMap.get(key);
    const x = normZero(-hx + (ix / segments) * width);
    const y = normZero(-hy + (iy / segments) * height);
    const z = normZero(-hz + (iz / segments) * depth);
    const idx = vertices.length;
    vertices.push([x, y, z]);
    // Smooth spherical-like UV mapping for welded box vertices
    const u = normZero(0.5 + Math.atan2(y, x) / (2 * Math.PI));
    const v = normZero(0.5 + z / Math.max(depth, 1e-6));
    uvs.push([clamp(u, 0, 1), clamp(v, 0, 1)]);
    vertMap.set(key, idx);
    return idx;
  };

  const faces = [];
  const pushFaceGrid = (mapFn) => {
    for (let u = 0; u < segments; u++) {
      for (let v = 0; v < segments; v++) {
        const i00 = getVert(...mapFn(u, v));
        const i10 = getVert(...mapFn(u + 1, v));
        const i11 = getVert(...mapFn(u + 1, v + 1));
        const i01 = getVert(...mapFn(u, v + 1));
        faces.push([i00, i10, i11, i01]);
      }
    }
  };

  // All 6 faces oriented outward CCW
  pushFaceGrid((u, v) => [u, v, segments]); // +Z
  pushFaceGrid((u, v) => [segments - u, v, 0]); // -Z
  pushFaceGrid((u, v) => [segments, u, v]); // +X
  pushFaceGrid((u, v) => [0, segments - u, v]); // -X
  pushFaceGrid((u, v) => [segments - u, segments, v]); // +Y
  pushFaceGrid((u, v) => [u, 0, v]); // -Y

  const { width: _w, height: _h, depth: _d, segments: _s, ...meshOpts } = o;
  return new Mesh3D({ ...meshOpts, vertices, faces, uvs });
}

export function createSphereMesh(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const radius = assertPositiveFinite(o.radius ?? 1.2, 'Mesh3D.sphere.radius');
  const widthSegments = assertIntRange(o.widthSegments ?? 24, 3, 128, 'Mesh3D.sphere.widthSegments');
  const heightSegments = assertIntRange(o.heightSegments ?? 16, 2, 128, 'Mesh3D.sphere.heightSegments');

  const vertices = [];
  const uvs = [];

  // North pole (+Z)
  vertices.push([0, 0, radius]);
  uvs.push([0.5, 0]);

  // Interior latitude rings
  for (let iy = 1; iy < heightSegments; iy++) {
    const vFrac = iy / heightSegments;
    const phi = vFrac * Math.PI;
    const sinP = Math.sin(phi);
    const cosP = Math.cos(phi);
    for (let ix = 0; ix < widthSegments; ix++) {
      const uFrac = ix / widthSegments;
      const theta = uFrac * Math.PI * 2;
      vertices.push([
        normZero(radius * sinP * Math.cos(theta)),
        normZero(radius * sinP * Math.sin(theta)),
        normZero(radius * cosP),
      ]);
      uvs.push([uFrac, vFrac]);
    }
  }

  // South pole (-Z)
  const southIdx = vertices.length;
  vertices.push([0, 0, -radius]);
  uvs.push([0.5, 1]);

  const faces = [];
  // North cap triangles
  for (let ix = 0; ix < widthSegments; ix++) {
    const next = (ix + 1) % widthSegments;
    faces.push([0, 1 + ix, 1 + next]);
  }
  // Body quads
  for (let iy = 0; iy < heightSegments - 2; iy++) {
    const rowA = 1 + iy * widthSegments;
    const rowB = 1 + (iy + 1) * widthSegments;
    for (let ix = 0; ix < widthSegments; ix++) {
      const next = (ix + 1) % widthSegments;
      faces.push([rowA + ix, rowB + ix, rowB + next, rowA + next]);
    }
  }
  // South cap triangles
  const lastRow = 1 + (heightSegments - 2) * widthSegments;
  for (let ix = 0; ix < widthSegments; ix++) {
    const next = (ix + 1) % widthSegments;
    faces.push([lastRow + ix, southIdx, lastRow + next]);
  }

  const { radius: _r, widthSegments: _ws, heightSegments: _hs, ...meshOpts } = o;
  return new Mesh3D({ ...meshOpts, vertices, faces, uvs });
}

export function createCylinderMesh(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const radiusTop = assertNonNegFinite(o.radiusTop ?? 1, 'Mesh3D.cylinder.radiusTop');
  const radiusBottom = assertNonNegFinite(o.radiusBottom ?? 1, 'Mesh3D.cylinder.radiusBottom');
  if (radiusTop <= 1e-9 && radiusBottom <= 1e-9) {
    throw new RangeError('Mesh3D.cylinder requires at least one of radiusTop or radiusBottom > 0');
  }
  const height = assertPositiveFinite(o.height ?? 2.4, 'Mesh3D.cylinder.height');
  const radialSegments = assertIntRange(o.radialSegments ?? 24, 3, 128, 'Mesh3D.cylinder.radialSegments');
  const heightSegments = assertIntRange(o.heightSegments ?? 1, 1, 64, 'Mesh3D.cylinder.heightSegments');
  const openEnded = Boolean(o.openEnded ?? false);

  const profile = [];
  for (let i = 0; i <= heightSegments; i++) {
    const t = i / heightSegments;
    const r = lerp(radiusBottom, radiusTop, t);
    const z = lerp(-height * 0.5, height * 0.5, t);
    profile.push([r, z]);
  }

  const {
    radiusTop: _rt,
    radiusBottom: _rb,
    height: _h,
    radialSegments: _rs,
    heightSegments: _hs,
    openEnded: _oe,
    ...meshOpts
  } = o;

  return revolve2D(profile, {
    ...meshOpts,
    segments: radialSegments,
    angle: Math.PI * 2,
    axis: 'z',
    capEnds: !openEnded,
    scale: 1,
  });
}

export function createConeMesh(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const radius = assertPositiveFinite(o.radius ?? 1.2, 'Mesh3D.cone.radius');
  const height = assertPositiveFinite(o.height ?? 2.4, 'Mesh3D.cone.height');
  const radialSegments = assertIntRange(o.radialSegments ?? 24, 3, 128, 'Mesh3D.cone.radialSegments');
  const openEnded = Boolean(o.openEnded ?? false);

  const { radius: _r, height: _h, radialSegments: _rs, openEnded: _oe, ...meshOpts } = o;
  return createCylinderMesh({
    ...meshOpts,
    radiusTop: 0,
    radiusBottom: radius,
    height,
    radialSegments,
    heightSegments: 1,
    openEnded,
  });
}

export function createTorusMesh(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const radius = assertPositiveFinite(o.radius ?? 1.4, 'Mesh3D.torus.radius');
  const tube = assertPositiveFinite(o.tube ?? 0.45, 'Mesh3D.torus.tube');
  const radialSegments = assertIntRange(o.radialSegments ?? 16, 3, 128, 'Mesh3D.torus.radialSegments');
  const tubularSegments = assertIntRange(o.tubularSegments ?? 32, 3, 256, 'Mesh3D.torus.tubularSegments');

  const vertices = [];
  const uvs = [];

  for (let j = 0; j < radialSegments; j++) {
    const vFrac = j / radialSegments;
    const vAng = vFrac * Math.PI * 2;
    const cosV = Math.cos(vAng);
    const sinV = Math.sin(vAng);
    for (let i = 0; i < tubularSegments; i++) {
      const uFrac = i / tubularSegments;
      const uAng = uFrac * Math.PI * 2;
      const cosU = Math.cos(uAng);
      const sinU = Math.sin(uAng);
      const rRing = radius + tube * cosV;
      vertices.push([
        normZero(rRing * cosU),
        normZero(rRing * sinU),
        normZero(tube * sinV),
      ]);
      uvs.push([uFrac, vFrac]);
    }
  }

  const faces = [];
  for (let j = 0; j < radialSegments; j++) {
    const jNext = (j + 1) % radialSegments;
    const rowA = j * tubularSegments;
    const rowB = jNext * tubularSegments;
    for (let i = 0; i < tubularSegments; i++) {
      const iNext = (i + 1) % tubularSegments;
      faces.push([rowA + i, rowA + iNext, rowB + iNext, rowB + i]);
    }
  }

  const { radius: _r, tube: _t, radialSegments: _rs, tubularSegments: _ts, ...meshOpts } = o;
  return new Mesh3D({ ...meshOpts, vertices, faces, uvs });
}

// ============================================================================
// Pure-JS Wavefront .obj Parser
// ============================================================================

/**
 * Parse a Wavefront .obj text string into a validated Mesh3D.
 * Supports `v`, `vt`, `vn`, `f` (v, v/vt, v//vn, v/vt/vn, negative relative indices), `#` comments, `o`/`g`.
 */
export function parseObjMesh(objText, opts = {}) {
  if (typeof objText !== 'string' || objText.trim().length === 0) {
    throw new TypeError('parseObjMesh requires a non-empty Wavefront .obj string');
  }
  const safeOpts = opts && typeof opts === 'object' ? opts : {};

  const baseVertices = [];
  const texCoords = [];
  const normals = [];
  const rawFaces = [];
  const groups = [];
  let hasAnyUv = false;

  const lines = objText.split(/\r?\n/);

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const rawLine = lines[lineIdx];
    const hashIdx = rawLine.indexOf('#');
    const clean = (hashIdx !== -1 ? rawLine.slice(0, hashIdx) : rawLine).trim();
    if (!clean) continue;

    const parts = clean.split(/\s+/);
    const cmd = parts[0];

    if (cmd === 'v') {
      if (parts.length < 4) {
        throw new SyntaxError(`OBJ line ${lineIdx + 1}: vertex "v" requires at least 3 coordinates`);
      }
      const x = Number(parts[1]);
      const y = Number(parts[2]);
      const z = Number(parts[3]);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        throw new RangeError(`OBJ line ${lineIdx + 1}: non-finite vertex coordinate`);
      }
      baseVertices.push([normZero(x), normZero(y), normZero(z)]);
    } else if (cmd === 'vt') {
      if (parts.length < 2) {
        throw new SyntaxError(`OBJ line ${lineIdx + 1}: texture coordinate "vt" requires at least u`);
      }
      const u = Number(parts[1]);
      const v = parts.length >= 3 ? Number(parts[2]) : 0;
      if (!Number.isFinite(u) || !Number.isFinite(v)) {
        throw new RangeError(`OBJ line ${lineIdx + 1}: non-finite texture coordinate`);
      }
      texCoords.push([normZero(u), normZero(v)]);
    } else if (cmd === 'vn') {
      if (parts.length < 4) {
        throw new SyntaxError(`OBJ line ${lineIdx + 1}: normal "vn" requires 3 coordinates`);
      }
      const nx = Number(parts[1]);
      const ny = Number(parts[2]);
      const nz = Number(parts[3]);
      if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz)) {
        throw new RangeError(`OBJ line ${lineIdx + 1}: non-finite normal coordinate`);
      }
      normals.push([normZero(nx), normZero(ny), normZero(nz)]);
    } else if (cmd === 'o' || cmd === 'g') {
      const gName = parts.slice(1).join(' ').trim();
      if (gName && !groups.includes(gName)) groups.push(gName);
    } else if (cmd === 'f') {
      if (parts.length < 4) {
        throw new SyntaxError(`OBJ line ${lineIdx + 1}: face "f" requires at least 3 vertices`);
      }
      const faceCorners = [];
      const seenInFace = new Set();
      for (let k = 1; k < parts.length; k++) {
        const tok = parts[k];
        const segs = tok.split('/');
        if (segs.length > 3 || segs[0] === '') {
          throw new SyntaxError(`OBJ line ${lineIdx + 1}: malformed face token "${tok}"`);
        }
        const rawV = Number(segs[0]);
        if (!Number.isInteger(rawV) || rawV === 0) {
          throw new RangeError(`OBJ line ${lineIdx + 1}: invalid vertex index "${segs[0]}"`);
        }
        const vIdx = rawV > 0 ? rawV - 1 : baseVertices.length + rawV;
        if (vIdx < 0 || vIdx >= baseVertices.length) {
          throw new RangeError(
            `OBJ line ${lineIdx + 1}: vertex index ${rawV} resolves to ${vIdx}, out of bounds [0, ${baseVertices.length - 1}]`,
          );
        }
        if (seenInFace.has(vIdx)) {
          throw new RangeError(`OBJ line ${lineIdx + 1}: duplicate vertex index ${vIdx} in face`);
        }
        seenInFace.add(vIdx);

        let vtIdx = -1;
        if (segs.length >= 2 && segs[1] !== '') {
          const rawVt = Number(segs[1]);
          if (!Number.isInteger(rawVt) || rawVt === 0) {
            throw new RangeError(`OBJ line ${lineIdx + 1}: invalid vt index "${segs[1]}"`);
          }
          vtIdx = rawVt > 0 ? rawVt - 1 : texCoords.length + rawVt;
          if (vtIdx < 0 || vtIdx >= texCoords.length) {
            throw new RangeError(
              `OBJ line ${lineIdx + 1}: vt index ${rawVt} resolves to ${vtIdx}, out of bounds [0, ${texCoords.length - 1}]`,
            );
          }
          hasAnyUv = true;
        }

        if (segs.length === 3 && segs[2] !== '') {
          const rawVn = Number(segs[2]);
          if (!Number.isInteger(rawVn) || rawVn === 0) {
            throw new RangeError(`OBJ line ${lineIdx + 1}: invalid vn index "${segs[2]}"`);
          }
          const vnIdx = rawVn > 0 ? rawVn - 1 : normals.length + rawVn;
          if (vnIdx < 0 || vnIdx >= normals.length) {
            throw new RangeError(
              `OBJ line ${lineIdx + 1}: vn index ${rawVn} resolves to ${vnIdx}, out of bounds [0, ${normals.length - 1}]`,
            );
          }
        }

        faceCorners.push({ vIdx, vtIdx });
      }
      rawFaces.push(faceCorners);
    }
    // `usemtl`, `mtllib`, `s`, `l`, `p` are ignored gracefully
  }

  if (baseVertices.length < 3 || rawFaces.length === 0) {
    throw new RangeError(
      `parseObjMesh produced empty mesh (vertices=${baseVertices.length}, faces=${rawFaces.length})`,
    );
  }

  // Resolve vertices & split at UV seams when a vertex has conflicting vt assignments
  const vertices = baseVertices.map((v) => [v[0], v[1], v[2]]);
  const assignedVt = new Int32Array(baseVertices.length).fill(-1);
  const seamSplitMap = new Map();
  const vertexUvAssigned = new Map();
  const faces = new Array(rawFaces.length);

  for (let fi = 0; fi < rawFaces.length; fi++) {
    const corners = rawFaces[fi];
    const faceIdx = new Array(corners.length);
    for (let k = 0; k < corners.length; k++) {
      const { vIdx, vtIdx } = corners[k];
      if (vtIdx === -1) {
        faceIdx[k] = vIdx;
      } else if (assignedVt[vIdx] === -1) {
        assignedVt[vIdx] = vtIdx;
        vertexUvAssigned.set(vIdx, texCoords[vtIdx]);
        faceIdx[k] = vIdx;
      } else {
        const existingUv = texCoords[assignedVt[vIdx]];
        const currUv = texCoords[vtIdx];
        if (
          assignedVt[vIdx] === vtIdx
          || (Math.abs(existingUv[0] - currUv[0]) <= 1e-12 && Math.abs(existingUv[1] - currUv[1]) <= 1e-12)
        ) {
          faceIdx[k] = vIdx;
        } else {
          const seamKey = `${vIdx}:${vtIdx}`;
          let splitIdx = seamSplitMap.get(seamKey);
          if (splitIdx === undefined) {
            splitIdx = vertices.length;
            const bv = baseVertices[vIdx];
            vertices.push([bv[0], bv[1], bv[2]]);
            vertexUvAssigned.set(splitIdx, currUv);
            seamSplitMap.set(seamKey, splitIdx);
          }
          faceIdx[k] = splitIdx;
        }
      }
    }
    faces[fi] = faceIdx;
  }

  let uvs = null;
  if (hasAnyUv && vertexUvAssigned.size > 0) {
    uvs = new Float64Array(vertices.length * 2);
    for (let i = 0; i < vertices.length; i++) {
      const uv = vertexUvAssigned.get(i);
      if (uv) {
        uvs[i * 2] = uv[0];
        uvs[i * 2 + 1] = uv[1];
      }
    }
  }

  return new Mesh3D({
    ...safeOpts,
    vertices,
    faces,
    uvs: safeOpts.uvs ?? uvs,
    meta: {
      ...(safeOpts.meta && typeof safeOpts.meta === 'object' ? safeOpts.meta : {}),
      objGroups: groups,
    },
  });
}

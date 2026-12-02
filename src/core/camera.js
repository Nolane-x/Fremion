/**
 * Virtual 2D Cinema Camera
 * - World coordinates centered at (0, 0)
 * - True logarithmic parallax zoom: Math.pow(Math.max(0.05, zoom), parallax)
 * - Zoom-invariant deterministic screen-space shake & breathing drift
 */

import { LAYOUT } from './palette.js';
import { pseudoNoise } from './prng.js';
import { transformPoint } from './node.js';

export class Camera {
  constructor(opts = {}) {
    this.x = opts.x ?? 0;
    this.y = opts.y ?? 0;
    this.zoom = opts.zoom ?? 1;
    this.rotation = opts.rotation ?? 0;
    this.seed = opts.seed ?? 1337;

    // Trauma-based camera shake (0..1)
    this.shakeTrauma = opts.shakeTrauma ?? 0;
    this.shakeFreq = opts.shakeFreq ?? 42;
    this.shakeMaxOffset = opts.shakeMaxOffset ?? 22;
    this.shakeMaxRot = opts.shakeMaxRot ?? 0.015;

    // Subtle organic breathing drift
    this.driftAmp = opts.driftAmp ?? 0;
    this.driftSpeed = opts.driftSpeed ?? 0.45;

    this._initialState = null;
  }

  captureInitialState() {
    this._initialState = {
      x: this.x,
      y: this.y,
      zoom: this.zoom,
      rotation: this.rotation,
      shakeTrauma: this.shakeTrauma,
      shakeFreq: this.shakeFreq,
      shakeMaxOffset: this.shakeMaxOffset,
      shakeMaxRot: this.shakeMaxRot,
      driftAmp: this.driftAmp,
      driftSpeed: this.driftSpeed,
    };
    return this;
  }

  resetToInitialState() {
    if (!this._initialState) return;
    Object.assign(this, this._initialState);
  }

  /**
   * Return 2D affine matrix [a, b, c, d, e, f] mapping world coords -> screen coords:
   * T(W/2 + sx + dx, H/2 + sy + dy) * S(z, z) * R(theta) * T(-x * p, -y * p)
   */
  getTransformMatrix(width = LAYOUT.width, height = LAYOUT.height, t = 0, parallax = 1) {
    if (parallax === 0) {
      return [1, 0, 0, 1, width * 0.5, height * 0.5];
    }

    const z = Math.pow(Math.max(0.05, this.zoom), parallax);
    const traumaSq = this.shakeTrauma * this.shakeTrauma;
    const phase = t * this.shakeFreq;
    const sx = traumaSq * this.shakeMaxOffset * pseudoNoise(this.seed + 1, phase);
    const sy = traumaSq * this.shakeMaxOffset * pseudoNoise(this.seed + 2, phase);
    const sr = traumaSq * this.shakeMaxRot * pseudoNoise(this.seed + 3, phase);

    const dx = this.driftAmp * Math.sin(t * this.driftSpeed) * parallax;
    const dy = this.driftAmp * 0.65 * Math.cos(t * this.driftSpeed * 0.83) * parallax;

    const theta = this.rotation * parallax + sr * parallax;
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);

    const a = z * cos;
    const b = z * sin;
    const c = -z * sin;
    const d = z * cos;

    const tx = -this.x * parallax;
    const ty = -this.y * parallax;

    const e = width * 0.5 + sx + dx + a * tx + c * ty;
    const f = height * 0.5 + sy + dy + b * tx + d * ty;

    return [a, b, c, d, e, f];
  }

  applyTransform(ctx, width = LAYOUT.width, height = LAYOUT.height, t = 0, parallax = 1) {
    const [a, b, c, d, e, f] = this.getTransformMatrix(width, height, t, parallax);
    ctx.transform(a, b, c, d, e, f);
  }

  worldToScreen(wx, wy, width = LAYOUT.width, height = LAYOUT.height, t = 0, parallax = 1) {
    const m = this.getTransformMatrix(width, height, t, parallax);
    return transformPoint(m, wx, wy);
  }

  screenToWorld(sx, sy, width = LAYOUT.width, height = LAYOUT.height, t = 0, parallax = 1) {
    const [a, b, c, d, e, f] = this.getTransformMatrix(width, height, t, parallax);
    const det = a * d - b * c;
    if (Math.abs(det) < 1e-12) {
      return { x: 0, y: 0 };
    }
    const dx = sx - e;
    const dy = sy - f;
    return {
      x: (d * dx - c * dy) / det,
      y: (-b * dx + a * dy) / det,
    };
  }

  focusOn(targetOrBounds, opts = {}) {
    const bounds = typeof targetOrBounds?.getWorldBounds === 'function'
      ? targetOrBounds.getWorldBounds()
      : targetOrBounds;
    if (!bounds || !Number.isFinite(bounds.x) || !Number.isFinite(bounds.y)) {
      throw new TypeError('Camera.focusOn requires a Node or valid bounds object { x, y, width, height }');
    }

    const padding = opts.padding ?? 120;
    const maxZoom = opts.maxZoom ?? 3.0;
    const minZoom = opts.minZoom ?? 0.05;
    const width = opts.width ?? LAYOUT.width;
    const height = opts.height ?? LAYOUT.height;

    const bw = bounds.width ?? 0;
    const bh = bounds.height ?? 0;

    this.x = bounds.x + bw * 0.5;
    this.y = bounds.y + bh * 0.5;

    if (bw > 0 && bh > 0) {
      const availW = Math.max(1, width - padding * 2);
      const availH = Math.max(1, height - padding * 2);
      const fitZoom = Math.min(availW / bw, availH / bh);
      this.zoom = Math.max(minZoom, Math.min(maxZoom, fitZoom));
    }
    return this;
  }
}

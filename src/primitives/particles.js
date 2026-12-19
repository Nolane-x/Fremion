/**
 * Deterministic Seeded Particles Primitive (Mulberry32)
 * - Pure closed-form (seed, t) evaluation — zero stateful dt accumulation, bit-identical seeks
 * - Supports 'starfield' | 'dust' | 'sparks'
 * - Immutable _-prefixed Float32Arrays (skipped by Node.captureInitialState)
 * - Safe 6px+ perimeter margin to guarantee zero 4px edge-bleed
 * - Handles count = 0 and count = 5000+ cleanly
 */

import { Node, deepClone } from '../core/node.js';
import { PALETTE, LAYOUT } from '../core/palette.js';
import { createPrng, deriveSeed } from '../core/prng.js';

function normZero(v) {
  return v === 0 ? 0 : v;
}

function wrapSigned(val, span) {
  if (span <= 0) return 0;
  const half = span * 0.5;
  return ((((val + half) % span) + span) % span) - half;
}

export class Particles extends Node {
  constructor(opts = {}) {
    super({ idPrefix: 'particles', ...opts });

    this.seed = Number.isFinite(Number(opts.seed)) ? (Number(opts.seed) >>> 0) : 1337;
    const rawCount = Number(opts.count ?? 60);
    this.count = Number.isFinite(rawCount) ? Math.max(0, Math.floor(rawCount)) : 0;

    this.mode = String(opts.mode ?? 'dust').toLowerCase();
    this.width = Math.max(0, Number.isFinite(Number(opts.width)) ? Number(opts.width) : LAYOUT.width);
    this.height = Math.max(0, Number.isFinite(Number(opts.height)) ? Number(opts.height) : LAYOUT.height);
    this.margin = Math.max(6, Number.isFinite(Number(opts.margin)) ? Number(opts.margin) : 8);

    this.color = opts.color ?? PALETTE.inkMuted;
    this.minRadius = Math.max(0.25, Number.isFinite(Number(opts.minRadius ?? opts.minSize))
      ? Number(opts.minRadius ?? opts.minSize)
      : 0.8);
    this.maxRadius = Math.max(this.minRadius, Number.isFinite(Number(opts.maxRadius ?? opts.maxSize))
      ? Number(opts.maxRadius ?? opts.maxSize)
      : 2.2);

    this.speed = Number.isFinite(Number(opts.speed))
      ? Number(opts.speed)
      : (this.mode === 'sparks' ? 260 : this.mode === 'starfield' ? 4 : 18);
    this.spread = Number.isFinite(Number(opts.spread)) ? Number(opts.spread) : Math.PI * 2;
    this.angle = Number.isFinite(Number(opts.angle)) ? Number(opts.angle) : -Math.PI * 0.5;
    this.gravity = Number.isFinite(Number(opts.gravity)) ? Number(opts.gravity) : (this.mode === 'sparks' ? 180 : 0);
    this.drag = Math.max(0, Number.isFinite(Number(opts.drag)) ? Number(opts.drag) : (this.mode === 'sparks' ? 2.2 : 0));
    this.burstAt = Number.isFinite(Number(opts.burstAt ?? opts.startTime ?? opts.at))
      ? Number(opts.burstAt ?? opts.startTime ?? opts.at)
      : 0;
    this.duration = Math.max(0.05, Number.isFinite(Number(opts.duration)) ? Number(opts.duration) : 1.4);

    this.meta = {
      allowOverlap: true,
      isBackdrop: this.mode !== 'sparks',
      ...(opts.meta || {}),
    };

    // Precompute immutable particle table via Mulberry32
    const n = this.count;
    this._x0 = new Float32Array(n);
    this._y0 = new Float32Array(n);
    this._vx = new Float32Array(n);
    this._vy = new Float32Array(n);
    this._size = new Float32Array(n);
    this._alpha = new Float32Array(n);
    this._phase = new Float32Array(n);
    this._freq = new Float32Array(n);
    this._life = new Float32Array(n);

    if (n > 0) {
      const prng = createPrng(deriveSeed(this.seed, `particles_${this.mode}`));
      const safeW = Math.max(0, this.width - this.margin * 2);
      const safeH = Math.max(0, this.height - this.margin * 2);

      for (let i = 0; i < n; i++) {
        this._size[i] = prng.float(this.minRadius, this.maxRadius);
        this._alpha[i] = prng.float(0.25, 0.9);
        this._phase[i] = prng.float(0, Math.PI * 2);
        this._freq[i] = prng.float(0.8, 3.2);

        if (this.mode === 'sparks') {
          this._x0[i] = prng.float(-4, 4);
          this._y0[i] = prng.float(-4, 4);
          const theta = this.angle + prng.float(-this.spread * 0.5, this.spread * 0.5);
          const spd = this.speed * prng.float(0.35, 1.15);
          this._vx[i] = Math.cos(theta) * spd;
          this._vy[i] = Math.sin(theta) * spd;
          this._life[i] = this.duration * prng.float(0.55, 1.0);
        } else {
          this._x0[i] = prng.float(-safeW * 0.5, safeW * 0.5);
          this._y0[i] = prng.float(-safeH * 0.5, safeH * 0.5);
          const driftTheta = prng.float(0, Math.PI * 2);
          const driftSpeed = this.speed * prng.float(0.3, 1.1);
          this._vx[i] = Math.cos(driftTheta) * driftSpeed;
          this._vy[i] = Math.sin(driftTheta) * driftSpeed;
          this._life[i] = this.duration;
        }
      }
    }
  }

  getLocalBounds() {
    if (this.count <= 0 || this.width <= 0 || this.height <= 0) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }
    return {
      x: normZero(-this.width * 0.5),
      y: normZero(-this.height * 0.5),
      width: normZero(this.width),
      height: normZero(this.height),
    };
  }

  evaluateParticle(i, t = 0) {
    if (i < 0 || i >= this.count) return null;
    const time = Number.isFinite(t) ? t : 0;
    const safeW = Math.max(0, this.width - this.margin * 2);
    const safeH = Math.max(0, this.height - this.margin * 2);
    if (safeW <= 0 || safeH <= 0) return null;

    const r = this._size[i];
    if (this.mode === 'sparks') {
      const dt = time - this.burstAt;
      const life = this._life[i];
      if (dt < 0 || dt > life || life <= 0) return null;
      const k = this.drag;
      const dragFactor = k > 1e-6 ? (1 - Math.exp(-k * dt)) / k : dt;
      const px = this._x0[i] + this._vx[i] * dragFactor;
      const py = this._y0[i] + this._vy[i] * dragFactor + 0.5 * this.gravity * dt * dt;
      if (Math.abs(px) + r > safeW * 0.5 || Math.abs(py) + r > safeH * 0.5) return null;
      const fade = 1 - dt / life;
      return { x: px, y: py, r, alpha: this._alpha[i] * fade * fade };
    }

    if (this.mode === 'starfield') {
      const px = wrapSigned(this._x0[i] + this._vx[i] * time, Math.max(1, safeW - r * 2));
      const py = wrapSigned(this._y0[i] + this._vy[i] * time, Math.max(1, safeH - r * 2));
      const twinkle = 0.55 + 0.45 * Math.sin(time * this._freq[i] + this._phase[i]);
      return { x: px, y: py, r, alpha: this._alpha[i] * twinkle };
    }

    // 'dust'
    const px = wrapSigned(
      this._x0[i] + this._vx[i] * time + Math.sin(time * this._freq[i] + this._phase[i]) * 12,
      Math.max(1, safeW - r * 2),
    );
    const py = wrapSigned(
      this._y0[i] + this._vy[i] * time + Math.cos(time * this._freq[i] * 0.8 + this._phase[i]) * 10,
      Math.max(1, safeH - r * 2),
    );
    const pulse = 0.7 + 0.3 * Math.sin(time * 0.9 + this._phase[i]);
    return { x: px, y: py, r, alpha: this._alpha[i] * pulse };
  }

  draw(ctx, t = 0) {
    if (this.count <= 0) return;
    const safeW = Math.max(0, this.width - this.margin * 2);
    const safeH = Math.max(0, this.height - this.margin * 2);
    if (safeW <= 0 || safeH <= 0) return;

    const time = Number.isFinite(t) ? t : 0;
    const useRectFastPath = this.count > 300 && this.mode !== 'sparks';

    ctx.save();
    const baseAlpha = ctx.globalAlpha ?? 1;
    ctx.fillStyle = this.color;

    for (let i = 0; i < this.count; i++) {
      const p = this.evaluateParticle(i, time);
      if (!p || p.alpha <= 0.002) continue;

      ctx.globalAlpha = baseAlpha * p.alpha;
      if (useRectFastPath && typeof ctx.fillRect === 'function') {
        ctx.fillRect(p.x - p.r, p.y - p.r, p.r * 2, p.r * 2);
      } else {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const cloned = new Particles({
      x: this.x,
      y: this.y,
      scaleX: this.scaleX,
      scaleY: this.scaleY,
      rotation: this.rotation,
      opacity: this.opacity,
      visible: this.visible,
      parallax: this.parallax,
      zIndex: this.zIndex,
      overlay: this.overlay,
      fpsStep: this.fpsStep,
      fpsPhase: this.fpsPhase,
      glowColor: this.glowColor,
      glowBlur: this.glowBlur,
      blendMode: this.blendMode,
      clipRect: this.clipRect ? deepClone(this.clipRect) : null,
      clipShape: this.clipShape ? deepClone(this.clipShape) : null,
      meta: this.meta ? deepClone(this.meta) : {},
      seed: this.seed,
      count: this.count,
      mode: this.mode,
      width: this.width,
      height: this.height,
      margin: this.margin,
      color: this.color && typeof this.color === 'object' ? deepClone(this.color) : this.color,
      minRadius: this.minRadius,
      maxRadius: this.maxRadius,
      speed: this.speed,
      spread: this.spread,
      angle: this.angle,
      gravity: this.gravity,
      drag: this.drag,
      burstAt: this.burstAt,
      duration: this.duration,
    });
    return this._finalizeCopy(cloned, safeOpts);
  }
}

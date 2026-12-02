/**
 * High-DPI Dual-Layer Obsidian Stage Renderer (`#fm-stage` + `#fm-math-layer`)
 * - Scene-scoped deterministic ID allocator
 * - 6-step Canvas2D render pass with Mulberry32-seeded film grain
 * - Camera-synchronized `#fm-math-layer` DOM matrix/opacity/visibility/clipPath pass
 * - Safe in Node headless environments when `document` is absent
 */

import { PALETTE, LAYOUT } from './palette.js';
import { Group, mulMatrix, invertMatrix, transformPoint, normalizeClipRect } from './node.js';
import { Camera } from './camera.js';
import { createPrng, deriveSeed } from './prng.js';

function polygonSignedArea(poly) {
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const p1 = poly[i];
    const p2 = poly[(i + 1) % poly.length];
    area += p1.x * p2.y - p2.x * p1.y;
  }
  return area * 0.5;
}

function clipPolygonHalfPlane(poly, a, b) {
  if (poly.length === 0) return [];
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const inside = (p) => abx * (p.y - a.y) - aby * (p.x - a.x) >= -1e-9;
  const intersect = (s, e) => {
    const ds = abx * (s.y - a.y) - aby * (s.x - a.x);
    const de = abx * (e.y - a.y) - aby * (e.x - a.x);
    const denom = ds - de;
    if (Math.abs(denom) < 1e-12) return { x: s.x, y: s.y };
    const t = ds / denom;
    return {
      x: s.x + t * (e.x - s.x),
      y: s.y + t * (e.y - s.y),
    };
  };

  const out = [];
  let prev = poly[poly.length - 1];
  let prevIn = inside(prev);
  for (const curr of poly) {
    const currIn = inside(curr);
    if (currIn) {
      if (!prevIn) out.push(intersect(prev, curr));
      out.push(curr);
    } else if (prevIn) {
      out.push(intersect(prev, curr));
    }
    prev = curr;
    prevIn = currIn;
  }
  return out;
}

function fmtClipPx(n) {
  const rounded = Number(n.toFixed(6));
  return Object.is(rounded, -0) ? 0 : rounded;
}

function computeDomClipPath(node, el, ancestorClips) {
  const hasOwnClip = !!node.clipRect;
  if (ancestorClips.length === 0 && !hasOwnClip) {
    return '';
  }

  const lb = typeof node.getLocalBounds === 'function' ? node.getLocalBounds() : { width: 0, height: 0 };
  const w = el.offsetWidth || lb.width || 0;
  const h = el.offsetHeight || lb.height || 0;

  if (ancestorClips.length === 0 && hasOwnClip) {
    const cr = normalizeClipRect(node.clipRect);
    if (cr.width <= 0 || cr.height <= 0) return 'inset(50%)';
    const top = h * 0.5 + cr.y;
    const left = w * 0.5 + cr.x;
    const right = w * 0.5 - (cr.x + cr.width);
    const bottom = h * 0.5 - (cr.y + cr.height);
    return `inset(${top}px ${right}px ${bottom}px ${left}px)`;
  }

  const nodeWorldMat = node.getWorldMatrix();
  const invNodeMat = invertMatrix(nodeWorldMat);
  if (!invNodeMat) return 'inset(50%)';

  const clips = hasOwnClip
    ? [...ancestorClips, { cr: normalizeClipRect(node.clipRect), worldMat: nodeWorldMat }]
    : ancestorClips;

  const quads = [];
  let allAxisAligned = true;

  for (const c of clips) {
    if (c.cr.width <= 0 || c.cr.height <= 0) return 'inset(50%)';
    const rel = mulMatrix(invNodeMat, c.worldMat);
    const axisZeroOffDiag = Math.abs(rel[1]) < 1e-9 && Math.abs(rel[2]) < 1e-9;
    const axisZeroDiag = Math.abs(rel[0]) < 1e-9 && Math.abs(rel[3]) < 1e-9;
    if (!axisZeroOffDiag && !axisZeroDiag) {
      allAxisAligned = false;
    }

    let quad = [
      transformPoint(rel, c.cr.x, c.cr.y),
      transformPoint(rel, c.cr.x + c.cr.width, c.cr.y),
      transformPoint(rel, c.cr.x + c.cr.width, c.cr.y + c.cr.height),
      transformPoint(rel, c.cr.x, c.cr.y + c.cr.height),
    ];
    if (polygonSignedArea(quad) < 0) {
      quad = [quad[0], quad[3], quad[2], quad[1]];
    }
    quads.push(quad);
  }

  if (allAxisAligned) {
    let minX = -Infinity;
    let minY = -Infinity;
    let maxX = Infinity;
    let maxY = Infinity;
    for (const q of quads) {
      const qMinX = Math.min(q[0].x, q[1].x, q[2].x, q[3].x);
      const qMaxX = Math.max(q[0].x, q[1].x, q[2].x, q[3].x);
      const qMinY = Math.min(q[0].y, q[1].y, q[2].y, q[3].y);
      const qMaxY = Math.max(q[0].y, q[1].y, q[2].y, q[3].y);
      minX = Math.max(minX, qMinX);
      maxX = Math.min(maxX, qMaxX);
      minY = Math.max(minY, qMinY);
      maxY = Math.min(maxY, qMaxY);
    }
    if (maxX <= minX + 1e-9 || maxY <= minY + 1e-9) {
      return 'inset(50%)';
    }
    const top = fmtClipPx(h * 0.5 + minY);
    const left = fmtClipPx(w * 0.5 + minX);
    const right = fmtClipPx(w * 0.5 - maxX);
    const bottom = fmtClipPx(h * 0.5 - maxY);
    return `inset(${top}px ${right}px ${bottom}px ${left}px)`;
  }

  let poly = quads[0];
  for (let i = 1; i < quads.length; i++) {
    const clipQuad = quads[i];
    for (let e = 0; e < clipQuad.length; e++) {
      const a = clipQuad[e];
      const b = clipQuad[(e + 1) % clipQuad.length];
      poly = clipPolygonHalfPlane(poly, a, b);
      if (poly.length === 0) break;
    }
    if (poly.length === 0) break;
  }

  if (poly.length < 3 || Math.abs(polygonSignedArea(poly)) < 1e-6) {
    return 'inset(50%)';
  }

  const pts = poly.map((p) => `${fmtClipPx(w * 0.5 + p.x)}px ${fmtClipPx(h * 0.5 + p.y)}px`);
  return `polygon(${pts.join(', ')})`;
}

export class Stage {
  constructor(opts = {}) {
    this.width = opts.width ?? LAYOUT.width;
    this.height = opts.height ?? LAYOUT.height;
    this.fps = opts.fps ?? LAYOUT.fps;
    this.seed = opts.seed ?? 1337;
    this.bg = opts.bg ?? PALETTE.bg;
    this.vignette = opts.vignette ?? 0.42;
    this.radialGlow = opts.radialGlow ?? 0.08;
    this.grainOpacity = opts.grainOpacity ?? 0.025;
    this.grainSize = opts.grainSize ?? 128;
    this.mathLayer = opts.mathLayer ?? null;

    this._idCounters = new Map();
    this.camera = opts.camera || new Camera({ seed: this.seed });
    this.root = new Group({ id: 'stage_root', stage: this });
    this.hud = new Group({ id: 'stage_hud', parallax: 0, stage: this });

    this._grainPixels = null;
    this._grainCanvas = null;
  }

  allocateId(prefix = 'node') {
    const key = String(prefix || 'node');
    const next = (this._idCounters.get(key) ?? 0) + 1;
    this._idCounters.set(key, next);
    return `${key}_${next}`;
  }

  add(...nodes) {
    for (const n of nodes) {
      if (!n) continue;
      n._attachStage(this);
      this.root.add(n);
    }
    return this;
  }

  addHud(...nodes) {
    for (const n of nodes) {
      if (!n) continue;
      n.parallax = 0;
      n._attachStage(this);
      this.hud.add(n);
    }
    return this;
  }

  _ensureGrainTile() {
    if (this._grainPixels) return;
    const size = this.grainSize;
    const total = size * size * 4;
    const pixels = new Uint8ClampedArray(total);
    const prng = createPrng(deriveSeed(this.seed, 'stage_grain'));

    for (let i = 0; i < total; i += 4) {
      const v = Math.floor(prng.next() * 256);
      pixels[i] = v;
      pixels[i + 1] = v;
      pixels[i + 2] = v;
      pixels[i + 3] = 255;
    }
    this._grainPixels = pixels;

    let canvas = null;
    if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
    } else if (typeof OffscreenCanvas !== 'undefined') {
      canvas = new OffscreenCanvas(size, size);
    }

    if (canvas) {
      const gctx = canvas.getContext('2d');
      if (gctx && typeof gctx.createImageData === 'function') {
        const imgData = gctx.createImageData(size, size);
        imgData.data.set(pixels);
        gctx.putImageData(imgData, 0, 0);
      }
      this._grainCanvas = canvas;
    }
  }

  _renderFilmGrain(ctx, W, H) {
    if (this.grainOpacity <= 0) return;
    this._ensureGrainTile();
    if (!this._grainCanvas) return;

    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, this.grainOpacity));
    if (typeof ctx.createPattern === 'function') {
      const pattern = ctx.createPattern(this._grainCanvas, 'repeat');
      if (pattern) {
        ctx.fillStyle = pattern;
        ctx.fillRect(0, 0, W, H);
        ctx.restore();
        return;
      }
    }
    if (typeof ctx.drawImage === 'function') {
      const s = this.grainSize;
      for (let y = 0; y < H; y += s) {
        for (let x = 0; x < W; x += s) {
          ctx.drawImage(this._grainCanvas, x, y);
        }
      }
    }
    ctx.restore();
  }

  _resolveMathLayer() {
    if (this.mathLayer) return this.mathLayer;
    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      return document.getElementById('fm-math-layer');
    }
    return null;
  }

  _syncMathLayer(t) {
    const layer = this._resolveMathLayer();
    if (!layer) return;

    const W = this.width;
    const H = this.height;
    let zOrder = 1;

    const visit = (node, parentOpacity, parentVisible, inheritedParallax, ancestorClips = []) => {
      const effectiveVisible = parentVisible && node.visible !== false;
      const effectiveOpacity = parentOpacity * Math.max(0, Math.min(1, node.opacity ?? 1));
      const effectiveParallax = inheritedParallax;

      const el = typeof node.getDomElement === 'function' ? node.getDomElement() : node._domElement;
      if (el) {
        if (el.parentNode !== layer && typeof layer.appendChild === 'function') {
          layer.appendChild(el);
        }
        if (el.style) {
          el.style.position = 'absolute';
          el.style.left = '0px';
          el.style.top = '0px';
          el.style.transformOrigin = '0 0';
          if (!effectiveVisible || effectiveOpacity <= 0.001) {
            el.style.visibility = 'hidden';
            el.style.opacity = '0';
            el.style.transform = '';
            el.style.clipPath = '';
            el.style.zIndex = '';
          } else {
            const camMat = this.camera.getTransformMatrix(W, H, t, effectiveParallax);
            const m = mulMatrix(camMat, node.getWorldMatrix());
            el.style.transform = `matrix(${m[0]}, ${m[1]}, ${m[2]}, ${m[3]}, ${m[4]}, ${m[5]}) translate(-50%, -50%)`;
            el.style.opacity = String(effectiveOpacity);
            el.style.visibility = 'visible';
            el.style.zIndex = String(zOrder++);
            el.style.clipPath = computeDomClipPath(node, el, ancestorClips);
          }
        }
      }

      if (node.children && node.children.length > 0) {
        const nextClips = node.clipRect
          ? [...ancestorClips, { cr: normalizeClipRect(node.clipRect), worldMat: node.getWorldMatrix() }]
          : ancestorClips;
        const sortedChildren = node.children.slice().sort((a, b) => a.zIndex - b.zIndex);
        for (const child of sortedChildren) {
          visit(child, effectiveOpacity, effectiveVisible, effectiveParallax, nextClips);
        }
      }
    };

    const worldNodes = this.root.children.slice().sort((a, b) => {
      const dp = (a.parallax ?? 1) - (b.parallax ?? 1);
      return dp !== 0 ? dp : (a.zIndex - b.zIndex);
    });
    for (const node of worldNodes) {
      visit(node, 1, true, node.parallax ?? 1);
    }

    const hudNodes = this.hud.children.slice().sort((a, b) => a.zIndex - b.zIndex);
    for (const node of hudNodes) {
      visit(node, 1, true, 0);
    }
  }

  /**
   * Render a complete deterministic frame at timestamp `t` (or integer frame via options.frame).
   */
  renderFrame(ctx, t, options = {}) {
    const W = this.width;
    const H = this.height;

    ctx.save();
    // 1. Deep obsidian base fill
    ctx.fillStyle = this.bg;
    ctx.fillRect(0, 0, W, H);

    // 2. Subtle atmospheric center radial bloom
    if (this.radialGlow > 0) {
      const grad = ctx.createRadialGradient(W * 0.5, H * 0.48, 20, W * 0.5, H * 0.5, Math.max(W, H) * 0.62);
      grad.addColorStop(0, `rgba(255, 255, 255, ${this.radialGlow})`);
      grad.addColorStop(0.55, `rgba(255, 255, 255, ${this.radialGlow * 0.18})`);
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, W, H);
    }

    // 3. World-space nodes sorted by (parallax, zIndex)
    const worldNodes = this.root.children.slice().sort((a, b) => {
      const dp = (a.parallax ?? 1) - (b.parallax ?? 1);
      return dp !== 0 ? dp : (a.zIndex - b.zIndex);
    });
    for (const node of worldNodes) {
      if (!node.visible || node.opacity <= 0.001) continue;
      ctx.save();
      this.camera.applyTransform(ctx, W, H, t, node.parallax ?? 1);
      node.render(ctx, t, this);
      ctx.restore();
    }

    // 4. Screen-locked HUD layer unified with Camera parallax=0 transform
    const hudNodes = this.hud.children.slice().sort((a, b) => a.zIndex - b.zIndex);
    for (const node of hudNodes) {
      if (!node.visible || node.opacity <= 0.001) continue;
      ctx.save();
      this.camera.applyTransform(ctx, W, H, t, 0);
      node.render(ctx, t, this);
      ctx.restore();
    }

    // 5. Subtle cinematic vignette
    if (this.vignette > 0) {
      const vig = ctx.createRadialGradient(W * 0.5, H * 0.5, H * 0.35, W * 0.5, H * 0.5, W * 0.72);
      vig.addColorStop(0, 'rgba(0,0,0,0)');
      vig.addColorStop(1, `rgba(0,0,0,${this.vignette})`);
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, W, H);
    }

    // 6. Deterministic seeded film grain + optional Studio composition grid
    this._renderFilmGrain(ctx, W, H);

    if (options.showGrid) {
      this._drawCompositionGrid(ctx, W, H);
    }

    ctx.restore();

    // Synchronize dual-layer DOM math overlay
    this._syncMathLayer(t);
  }

  _drawCompositionGrid(ctx, W, H) {
    ctx.save();
    ctx.strokeStyle = 'rgba(234, 179, 8, 0.22)';
    ctx.lineWidth = 1;
    ctx.setLineDash([6, 6]);
    // Safe margin box
    ctx.strokeRect(LAYOUT.safeX, LAYOUT.safeY, W - LAYOUT.safeX * 2, H - LAYOUT.safeY * 2);

    // Bottom TimelineRuler HUD reserve line
    const rulerY = H - LAYOUT.rulerHeight;
    ctx.strokeStyle = 'rgba(234, 179, 8, 0.32)';
    ctx.beginPath();
    ctx.moveTo(0, rulerY);
    ctx.lineTo(W, rulerY);
    ctx.stroke();

    // Rule of thirds
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
    for (const f of [1 / 3, 2 / 3]) {
      ctx.beginPath();
      ctx.moveTo(W * f, 0);
      ctx.lineTo(W * f, H);
      ctx.moveTo(0, H * f);
      ctx.lineTo(W, H * f);
      ctx.stroke();
    }

    // Center crosshair
    ctx.strokeStyle = 'rgba(96, 165, 250, 0.28)';
    ctx.beginPath();
    ctx.moveTo(W * 0.5 - 24, H * 0.5);
    ctx.lineTo(W * 0.5 + 24, H * 0.5);
    ctx.moveTo(W * 0.5, H * 0.5 - 24);
    ctx.lineTo(W * 0.5, H * 0.5 + 24);
    ctx.stroke();
    ctx.restore();
  }
}

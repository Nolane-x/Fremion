/**
 * Browser-Safe MultiPlaneMedia Primitive
 * - Depth-layered parallax archival & vector cutout stack (`planes`)
 * - Integrates seamlessly with `ArchivalMedia` and `RenderGate` (fails loudly on missing/corrupt assets)
 * - Keeps `Node` planes inside `_planeNodes` (non-clobbered across `captureInitialState()`/`resetToInitialState()`)
 * - Camera-linked depth parallax, per-plane opacity/blur/mask, safe-area clamping, and `getAuditSubBounds()`
 * - Zero static platform imports, zero unseeded randomness, zero wall-clock timers, zero banned fallback fonts
 */

import { Node, mulMatrix, invertMatrix, transformPoint } from '../core/node.js';
import { PALETTE, LAYOUT } from '../core/palette.js';
import { clamp } from '../core/easing.js';
import { ArchivalMedia } from './archival-media.js';

const VALID_MASK_TYPES = new Set(['rect', 'circle', 'ellipse']);

function normZero(v) {
  return Math.abs(v) < 1e-12 ? 0 : v;
}

function assertPlainOpts(opts, name) {
  if (opts !== undefined && (!opts || typeof opts !== 'object' || Array.isArray(opts))) {
    throw new TypeError(`${name} requires an options object`);
  }
}

function assertFiniteNum(val, label) {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new RangeError(`${label} must be a finite number, got ${val}`);
  }
  return normZero(val);
}

function assertPositiveFinite(val, label) {
  assertFiniteNum(val, label);
  if (val <= 0) {
    throw new RangeError(`${label} must be > 0, got ${val}`);
  }
  return normZero(val);
}

function assertNonNegativeFinite(val, label) {
  assertFiniteNum(val, label);
  if (val < 0) {
    throw new RangeError(`${label} must be >= 0, got ${val}`);
  }
  return normZero(val);
}

function normalizeMaskSpec(rawMask, index) {
  if (rawMask === undefined || rawMask === null) return null;
  if (typeof rawMask !== 'object' || Array.isArray(rawMask)) {
    throw new TypeError(`MultiPlaneMedia plane[${index}].mask must be an object or null`);
  }
  if (typeof rawMask.type !== 'string' || !VALID_MASK_TYPES.has(rawMask.type)) {
    throw new RangeError(
      `Unknown MultiPlaneMedia mask.type "${rawMask.type}" at plane[${index}]; expected 'rect', 'circle', or 'ellipse'`,
    );
  }

  const x = assertFiniteNum(rawMask.x ?? 0, `MultiPlaneMedia plane[${index}].mask.x`);
  const y = assertFiniteNum(rawMask.y ?? 0, `MultiPlaneMedia plane[${index}].mask.y`);

  if (rawMask.type === 'rect') {
    const width = rawMask.width !== undefined
      ? assertPositiveFinite(rawMask.width, `MultiPlaneMedia plane[${index}].mask.width`)
      : null;
    const height = rawMask.height !== undefined
      ? assertPositiveFinite(rawMask.height, `MultiPlaneMedia plane[${index}].mask.height`)
      : null;
    return { type: 'rect', x, y, width, height };
  }

  if (rawMask.type === 'circle') {
    const radius = rawMask.radius !== undefined
      ? assertPositiveFinite(rawMask.radius, `MultiPlaneMedia plane[${index}].mask.radius`)
      : null;
    return { type: 'circle', x, y, radius };
  }

  const rx = rawMask.rx !== undefined
    ? assertPositiveFinite(rawMask.rx, `MultiPlaneMedia plane[${index}].mask.rx`)
    : null;
  const ry = rawMask.ry !== undefined
    ? assertPositiveFinite(rawMask.ry, `MultiPlaneMedia plane[${index}].mask.ry`)
    : null;
  return { type: 'ellipse', x, y, rx, ry };
}

function traceEllipseOrCircle(ctx, cx, cy, rx, ry) {
  if (Math.abs(rx - ry) < 1e-6 && typeof ctx.arc === 'function') {
    ctx.arc(cx, cy, rx, 0, Math.PI * 2);
    return;
  }
  if (typeof ctx.ellipse === 'function') {
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    return;
  }
  const k = (4 * (Math.SQRT2 - 1)) / 3;
  const kx = k * rx;
  const ky = k * ry;
  ctx.moveTo(cx + rx, cy);
  ctx.bezierCurveTo(cx + rx, cy + ky, cx + kx, cy + ry, cx, cy + ry);
  ctx.bezierCurveTo(cx - kx, cy + ry, cx - rx, cy + ky, cx - rx, cy);
  ctx.bezierCurveTo(cx - rx, cy - ky, cx - kx, cy - ry, cx, cy - ry);
  ctx.bezierCurveTo(cx + kx, cy - ry, cx + rx, cy - ky, cx + rx, cy);
}

function isValidPlaneNode(node) {
  return Boolean(
    node
    && typeof node === 'object'
    && !Array.isArray(node)
    && (typeof node.render === 'function' || typeof node.draw === 'function' || typeof node.getLocalBounds === 'function'),
  );
}

function isAttachedToStageTree(node) {
  let curr = node;
  while (curr) {
    if (curr.id === 'stage_root' || curr.id === 'stage_hud') return true;
    curr = curr.parent;
  }
  return false;
}

export class MultiPlaneMedia extends Node {
  constructor(opts = {}) {
    assertPlainOpts(opts, 'MultiPlaneMedia');
    const safeOpts = opts ?? {};

    const width = assertPositiveFinite(safeOpts.width ?? 1280, 'MultiPlaneMedia width');
    const height = assertPositiveFinite(safeOpts.height ?? 720, 'MultiPlaneMedia height');
    const parallaxStrength = assertFiniteNum(safeOpts.parallaxStrength ?? 1.0, 'MultiPlaneMedia parallaxStrength');
    const borderWidth = assertNonNegativeFinite(safeOpts.borderWidth ?? 1, 'MultiPlaneMedia borderWidth');
    const fps = assertPositiveFinite(safeOpts.fps ?? LAYOUT.fps, 'MultiPlaneMedia fps');

    if (safeOpts.planes !== undefined && !Array.isArray(safeOpts.planes)) {
      throw new TypeError('MultiPlaneMedia planes must be an Array');
    }
    const rawPlanes = safeOpts.planes ?? [];

    const strictOffline = Boolean(safeOpts.strictOffline ?? false);
    const strictAsset = Boolean(safeOpts.strictAsset ?? false);
    const clipToBounds = safeOpts.clipToBounds ?? true;
    const showBorder = Boolean(safeOpts.showBorder ?? false);
    const borderColor = safeOpts.borderColor ?? PALETTE.inkFaint;
    const crossOrigin = safeOpts.crossOrigin ?? 'anonymous';

    const planeMedias = [];
    const planeMediaMap = new Map();
    const planeNodes = new Map();
    const animateDepthFns = new Map();
    const seenIds = new Set();
    const normalizedPlanes = [];
    let hasTimeAnimatedPlane = false;

    for (let i = 0; i < rawPlanes.length; i++) {
      const raw = rawPlanes[i];
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new TypeError(`MultiPlaneMedia plane at index ${i} must be an object`);
      }

      const hasSrc = typeof raw.src === 'string' && raw.src.trim().length > 0;
      if (raw.src !== undefined && raw.src !== null && typeof raw.src !== 'string') {
        throw new TypeError(`MultiPlaneMedia plane[${i}].src must be a string`);
      }

      const hasNode = raw.node !== undefined && raw.node !== null;
      if (hasNode && !isValidPlaneNode(raw.node)) {
        throw new TypeError(`MultiPlaneMedia plane[${i}].node must be a Fremion Node instance`);
      }

      const hasExplicitDims = (
        typeof raw.width === 'number' && Number.isFinite(raw.width) && raw.width > 0
        && typeof raw.height === 'number' && Number.isFinite(raw.height) && raw.height > 0
      );

      if (!hasSrc && !hasNode && !hasExplicitDims) {
        throw new TypeError(
          `MultiPlaneMedia plane[${i}] must specify valid "src", "node", or explicit positive { width, height }`,
        );
      }

      let id;
      if (raw.id !== undefined && raw.id !== null) {
        if (typeof raw.id !== 'string') {
          throw new TypeError(`MultiPlaneMedia plane[${i}].id must be a string`);
        }
        id = raw.id.normalize('NFC').trim();
        if (!id) {
          throw new RangeError(`MultiPlaneMedia plane[${i}].id must be non-empty`);
        }
        if (seenIds.has(id)) {
          throw new Error(`Duplicate MultiPlaneMedia plane id "${id}"`);
        }
      } else {
        let seq = i;
        id = `plane_${seq}`;
        while (seenIds.has(id)) {
          seq += 1;
          id = `plane_${seq}`;
        }
      }
      seenIds.add(id);

      const depth = assertFiniteNum(raw.depth ?? 0, `MultiPlaneMedia plane[${i}].depth`);
      const defaultParallax = clamp(1 - depth * 0.25, 0.1, 2.0);
      const parallaxFactor = raw.parallaxFactor !== undefined && raw.parallaxFactor !== null
        ? assertFiniteNum(raw.parallaxFactor, `MultiPlaneMedia plane[${i}].parallaxFactor`)
        : normZero(defaultParallax);

      const px = assertFiniteNum(raw.x ?? 0, `MultiPlaneMedia plane[${i}].x`);
      const py = assertFiniteNum(raw.y ?? 0, `MultiPlaneMedia plane[${i}].y`);

      const opacity = assertFiniteNum(raw.opacity ?? 1, `MultiPlaneMedia plane[${i}].opacity`);
      if (opacity < 0 || opacity > 1) {
        throw new RangeError(`MultiPlaneMedia plane[${i}].opacity must be in [0, 1], got ${opacity}`);
      }

      const rawBlurPx = assertNonNegativeFinite(raw.blurPx ?? 0, `MultiPlaneMedia plane[${i}].blurPx`);
      const blurPx = clamp(rawBlurPx, 0, 32);

      const mask = normalizeMaskSpec(raw.mask, i);

      const planeBorderWidth = assertNonNegativeFinite(
        raw.borderWidth ?? 0,
        `MultiPlaneMedia plane[${i}].borderWidth`,
      );
      const planeBorderColor = raw.borderColor ?? PALETTE.inkFaint;

      const driftAmp = assertNonNegativeFinite(raw.driftAmp ?? 0, `MultiPlaneMedia plane[${i}].driftAmp`);
      const driftFreq = assertNonNegativeFinite(
        raw.driftFreq ?? (driftAmp > 0 ? 0.5 : 0),
        `MultiPlaneMedia plane[${i}].driftFreq`,
      );
      const driftPhase = assertFiniteNum(raw.driftPhase ?? 0, `MultiPlaneMedia plane[${i}].driftPhase`);

      if (raw.animateDepth !== undefined && raw.animateDepth !== null) {
        if (typeof raw.animateDepth !== 'function') {
          throw new TypeError(`MultiPlaneMedia plane[${i}].animateDepth must be a function`);
        }
        animateDepthFns.set(id, raw.animateDepth);
        hasTimeAnimatedPlane = true;
      }

      if (raw.width !== undefined && raw.width !== null) {
        assertPositiveFinite(raw.width, `MultiPlaneMedia plane[${i}].width`);
      }
      if (raw.height !== undefined && raw.height !== null) {
        assertPositiveFinite(raw.height, `MultiPlaneMedia plane[${i}].height`);
      }

      const grayscale = raw.grayscale ?? true;
      const vignette = raw.vignette ?? false;
      const kenBurns = Boolean(raw.kenBurns ?? false);

      let media = null;
      let planeW = raw.width ?? width;
      let planeH = raw.height ?? height;

      if (hasSrc) {
        media = new ArchivalMedia({
          id: `mpm_${id}`,
          src: raw.src,
          baseUrl: raw.baseUrl ?? safeOpts.baseUrl ?? null,
          strictOffline,
          strictAsset,
          crossOrigin: raw.crossOrigin ?? crossOrigin,
          grayscale,
          desaturate: raw.desaturate,
          contrast: raw.contrast,
          vignette,
          vignetteStrength: raw.vignetteStrength,
          borderColor: planeBorderColor,
          borderWidth: planeBorderWidth,
          width: raw.width,
          height: raw.height,
          maxWidth: raw.maxWidth,
          maxHeight: raw.maxHeight,
          kenBurns,
          kenBurnsProgress: raw.kenBurnsProgress,
          kenBurnsStart: raw.kenBurnsStart,
          kenBurnsDuration: raw.kenBurnsDuration,
          zoomFrom: raw.zoomFrom ?? raw.zoomStart ?? raw.zoom,
          zoomTo: raw.zoomTo ?? raw.zoomEnd,
          panFromX: raw.panFromX,
          panToX: raw.panToX ?? raw.panX,
          panFromY: raw.panFromY,
          panToY: raw.panToY ?? raw.panY,
        });
        planeMedias.push(media);
        planeMediaMap.set(id, media);
        planeW = media.width;
        planeH = media.height;
      }

      if (hasNode) {
        planeNodes.set(id, raw.node);
        if (raw.node.isTimeDependent === true) {
          hasTimeAnimatedPlane = true;
        }
        if (!hasSrc && (raw.width === undefined || raw.height === undefined)) {
          const lb = typeof raw.node.getLocalBounds === 'function' ? raw.node.getLocalBounds() : null;
          if (raw.width === undefined) {
            planeW = lb && Number.isFinite(lb.width) && lb.width > 0 ? lb.width : width;
          }
          if (raw.height === undefined) {
            planeH = lb && Number.isFinite(lb.height) && lb.height > 0 ? lb.height : height;
          }
        }
      }

      if (kenBurns || (driftAmp > 0 && driftFreq > 0)) {
        hasTimeAnimatedPlane = true;
      }

      normalizedPlanes.push({
        id,
        order: i,
        src: hasSrc ? String(raw.src) : null,
        hasNode,
        depth,
        parallaxFactor,
        x: px,
        y: py,
        width: normZero(planeW),
        height: normZero(planeH),
        opacity,
        blurPx,
        mask,
        grayscale: Boolean(grayscale),
        vignette: Boolean(vignette),
        kenBurns,
        driftAmp,
        driftFreq,
        driftPhase,
        borderColor: planeBorderColor,
        borderWidth: planeBorderWidth,
        visible: raw.visible !== false,
      });
    }

    super({
      idPrefix: 'multi_plane',
      ...safeOpts,
      isTimeDependent: safeOpts.isTimeDependent ?? hasTimeAnimatedPlane,
    });

    this.width = width;
    this.height = height;
    this.strictOffline = strictOffline;
    this.strictAsset = strictAsset;
    this.parallaxStrength = parallaxStrength;
    this.clipToBounds = Boolean(clipToBounds);
    this.showBorder = showBorder;
    this.borderColor = borderColor;
    this.borderWidth = borderWidth;
    this.fps = fps;

    // Plain JSON-safe plane metadata (snapshot-safe across Node.captureInitialState)
    this.planes = normalizedPlanes;

    // Internal _-prefixed references (never clobbered by deepClone)
    this._planeMedias = planeMedias;
    this._planeMediaMap = planeMediaMap;
    this._planeNodes = planeNodes;
    this._animateDepthFns = animateDepthFns;
    this._renderGate = safeOpts.renderGate ?? null;
    this._readyPromise = Promise.all(this._planeMedias.map((m) => m.whenReady())).then(() => this);
    this._readyPromise.catch(() => {});

    if (this._renderGate) {
      this.registerWithRenderGate(this._renderGate);
    }
  }

  getPlane(idOrIndex) {
    if (typeof idOrIndex === 'number' && Number.isInteger(idOrIndex)) {
      return this.planes[idOrIndex] ?? null;
    }
    if (typeof idOrIndex === 'string') {
      const key = idOrIndex.normalize('NFC').trim();
      return this.planes.find((p) => p.id === key) ?? null;
    }
    return null;
  }

  getPlaneNode(idOrIndex) {
    const plane = this.getPlane(idOrIndex);
    if (!plane) return null;
    return this._planeNodes.get(plane.id) ?? null;
  }

  getPlaneMedia(idOrIndex) {
    const plane = this.getPlane(idOrIndex);
    if (!plane) return null;
    return this._planeMediaMap.get(plane.id) ?? null;
  }

  _attachStage(stage) {
    super._attachStage(stage);
    for (const pMedia of this._planeMedias) {
      if (pMedia && typeof pMedia._attachStage === 'function') {
        pMedia._attachStage(stage);
      }
    }
    for (const pNode of this._planeNodes.values()) {
      if (pNode && !isAttachedToStageTree(pNode) && typeof pNode._attachStage === 'function') {
        pNode._attachStage(stage);
      }
    }
  }

  captureInitialState() {
    super.captureInitialState();
    for (const pNode of this._planeNodes.values()) {
      if (pNode && !isAttachedToStageTree(pNode) && typeof pNode.captureInitialState === 'function') {
        pNode.captureInitialState();
      }
    }
    for (const pMedia of this._planeMedias) {
      if (pMedia && typeof pMedia.captureInitialState === 'function') {
        pMedia.captureInitialState();
      }
    }
    return this;
  }

  resetToInitialState() {
    super.resetToInitialState();
    for (const pNode of this._planeNodes.values()) {
      if (pNode && !isAttachedToStageTree(pNode) && typeof pNode.resetToInitialState === 'function') {
        pNode.resetToInitialState();
      }
    }
    for (const pMedia of this._planeMedias) {
      if (pMedia && typeof pMedia.resetToInitialState === 'function') {
        pMedia.resetToInitialState();
      }
    }
  }

  whenReady() {
    return this._readyPromise;
  }

  registerWithRenderGate(renderGate) {
    if (!renderGate || typeof renderGate.delayRender !== 'function') return this;
    this._renderGate = renderGate;
    const hasAsyncMedia = this._planeMedias.some(
      (m) => m.src && (typeof Image !== 'undefined' || m.strictAsset),
    );
    if (!hasAsyncMedia) return this;

    const handle = renderGate.delayRender(`multi_plane_${this.id}`);
    this.whenReady().then(
      () => renderGate.continueRender(handle),
      (err) => renderGate.cancelRender(err),
    );
    return this;
  }

  _computePlaneParallaxOffset(plane, stage = null, t = 0) {
    const safeT = Number.isFinite(t) ? t : 0;
    let effParallaxFactor = Number.isFinite(plane.parallaxFactor) ? plane.parallaxFactor : 1;
    let extraDx = 0;
    let extraDy = 0;

    const animateFn = this._animateDepthFns.get(plane.id);
    if (animateFn) {
      const res = animateFn(safeT, plane);
      if (typeof res === 'number' && Number.isFinite(res)) {
        const effDepth = plane.depth + res;
        effParallaxFactor = clamp(1 - effDepth * 0.25, 0.1, 2.0);
      } else if (res && typeof res === 'object') {
        if (typeof res.parallaxFactor === 'number' && Number.isFinite(res.parallaxFactor)) {
          effParallaxFactor = res.parallaxFactor;
        } else if (typeof res.depth === 'number' && Number.isFinite(res.depth)) {
          effParallaxFactor = clamp(1 - res.depth * 0.25, 0.1, 2.0);
        }
        if (typeof res.dx === 'number' && Number.isFinite(res.dx)) extraDx += res.dx;
        if (typeof res.dy === 'number' && Number.isFinite(res.dy)) extraDy += res.dy;
      }
    }

    const cam = stage?.camera ?? this._stage?.camera ?? null;
    let dx = extraDx;
    let dy = extraDy;
    if (cam) {
      const camX = Number.isFinite(cam.x) ? cam.x : 0;
      const camY = Number.isFinite(cam.y) ? cam.y : 0;
      const rawZoom = Number.isFinite(cam.zoom) && Math.abs(cam.zoom) > 1e-6 ? cam.zoom : 1;
      const invZoom = 1 / Math.max(0.05, Math.abs(rawZoom));
      const factor = (1 - effParallaxFactor) * this.parallaxStrength * invZoom;
      dx += factor * camX;
      dy += factor * camY;
    }

    if (plane.driftAmp > 0 && plane.driftFreq > 0) {
      dx += plane.driftAmp * Math.sin(2 * Math.PI * plane.driftFreq * safeT + plane.driftPhase);
    }

    return {
      dx: normZero(dx),
      dy: normZero(dy),
    };
  }

  _resolvePlaneLocalBox(plane, stage = null, t = 0) {
    const pNode = this._planeNodes.get(plane.id);
    const pMedia = this._planeMediaMap.get(plane.id);
    const { dx, dy } = this._computePlaneParallaxOffset(plane, stage, t);
    const cx = plane.x + dx;
    const cy = plane.y + dy;

    let minX;
    let minY;
    let maxX;
    let maxY;

    if (pNode && !pMedia && typeof pNode.getLocalBounds === 'function') {
      const nb = pNode.getLocalBounds();
      const nw = nb?.width ?? 0;
      const nh = nb?.height ?? 0;
      if (nw > 0 || nh > 0) {
        const m = typeof pNode.getLocalMatrix === 'function' ? pNode.getLocalMatrix() : [1, 0, 0, 1, pNode.x ?? 0, pNode.y ?? 0];
        const lx = nb.x ?? 0;
        const ly = nb.y ?? 0;
        const c1 = transformPoint(m, lx, ly);
        const c2 = transformPoint(m, lx + nw, ly);
        const c3 = transformPoint(m, lx + nw, ly + nh);
        const c4 = transformPoint(m, lx, ly + nh);
        minX = cx + Math.min(c1.x, c2.x, c3.x, c4.x);
        minY = cy + Math.min(c1.y, c2.y, c3.y, c4.y);
        maxX = cx + Math.max(c1.x, c2.x, c3.x, c4.x);
        maxY = cy + Math.max(c1.y, c2.y, c3.y, c4.y);
      }
    }

    if (minX === undefined) {
      const hw = (plane.width || 0) * 0.5;
      const hh = (plane.height || 0) * 0.5;
      minX = cx - hw;
      minY = cy - hh;
      maxX = cx + hw;
      maxY = cy + hh;
    }

    return {
      x: normZero(minX),
      y: normZero(minY),
      width: normZero(Math.max(0, maxX - minX)),
      height: normZero(Math.max(0, maxY - minY)),
    };
  }

  alignPlanesToSafeArea(opts = {}) {
    assertPlainOpts(opts, 'MultiPlaneMedia.alignPlanesToSafeArea');
    const safeOpts = opts ?? {};
    const stageW = assertPositiveFinite(
      safeOpts.stageWidth ?? this._stage?.width ?? LAYOUT.width,
      'MultiPlaneMedia.alignPlanesToSafeArea stageWidth',
    );
    const stageH = assertPositiveFinite(
      safeOpts.stageHeight ?? this._stage?.height ?? LAYOUT.height,
      'MultiPlaneMedia.alignPlanesToSafeArea stageHeight',
    );
    const safeX = assertNonNegativeFinite(safeOpts.safeX ?? LAYOUT.safeX, 'safeX');
    const safeY = assertNonNegativeFinite(safeOpts.safeY ?? LAYOUT.safeY, 'safeY');
    const rulerHeight = assertNonNegativeFinite(safeOpts.rulerHeight ?? LAYOUT.rulerHeight, 'rulerHeight');
    const hasTimelineRuler = Boolean(safeOpts.hasTimelineRuler ?? false);
    const maxBottom = hasTimelineRuler ? stageH - rulerHeight : stageH - safeY;

    const worldMinX = -stageW * 0.5 + safeX;
    const worldMaxX = stageW * 0.5 - safeX;
    const worldMinY = -stageH * 0.5 + safeY;
    const worldMaxY = -stageH * 0.5 + maxBottom;

    const inv = invertMatrix(this.getWorldMatrix());
    let localMinX;
    let localMaxX;
    let localMinY;
    let localMaxY;
    if (inv) {
      const p1 = transformPoint(inv, worldMinX, worldMinY);
      const p2 = transformPoint(inv, worldMaxX, worldMinY);
      const p3 = transformPoint(inv, worldMaxX, worldMaxY);
      const p4 = transformPoint(inv, worldMinX, worldMaxY);
      localMinX = Math.min(p1.x, p2.x, p3.x, p4.x);
      localMaxX = Math.max(p1.x, p2.x, p3.x, p4.x);
      localMinY = Math.min(p1.y, p2.y, p3.y, p4.y);
      localMaxY = Math.max(p1.y, p2.y, p3.y, p4.y);
    } else {
      localMinX = worldMinX - (this.x ?? 0);
      localMaxX = worldMaxX - (this.x ?? 0);
      localMinY = worldMinY - (this.y ?? 0);
      localMaxY = worldMaxY - (this.y ?? 0);
    }

    if (this.clipToBounds) {
      localMinX = Math.max(localMinX, -this.width * 0.5);
      localMaxX = Math.min(localMaxX, this.width * 0.5);
      localMinY = Math.max(localMinY, -this.height * 0.5);
      localMaxY = Math.min(localMaxY, this.height * 0.5);
    }

    const availW = Math.max(0, localMaxX - localMinX);
    const availH = Math.max(0, localMaxY - localMinY);

    for (const plane of this.planes) {
      const box = this._resolvePlaneLocalBox(plane, this._stage, 0);
      const pw = box.width;
      const ph = box.height;
      const curCenterX = box.x + pw * 0.5;
      const curCenterY = box.y + ph * 0.5;

      let targetCenterX = curCenterX;
      if (pw >= availW) {
        targetCenterX = (localMinX + localMaxX) * 0.5;
      } else {
        targetCenterX = clamp(curCenterX, localMinX + pw * 0.5, localMaxX - pw * 0.5);
      }

      let targetCenterY = curCenterY;
      if (ph >= availH) {
        targetCenterY = (localMinY + localMaxY) * 0.5;
      } else {
        targetCenterY = clamp(curCenterY, localMinY + ph * 0.5, localMaxY - ph * 0.5);
      }

      plane.x = normZero(plane.x + (targetCenterX - curCenterX));
      plane.y = normZero(plane.y + (targetCenterY - curCenterY));
    }

    return this;
  }

  getLocalBounds(t = null, stage = null) {
    if (this.clipToBounds) {
      return {
        x: normZero(-this.width * 0.5),
        y: normZero(-this.height * 0.5),
        width: normZero(this.width),
        height: normZero(this.height),
      };
    }

    const safeT = t !== null && t !== undefined && Number.isFinite(t) ? t : 0;
    const effStage = stage ?? this._stage;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const plane of this.planes) {
      if (!plane || plane.visible === false || plane.opacity <= 0.001) continue;
      const pNode = this._planeNodes.get(plane.id);
      if (pNode && (pNode.visible === false || (pNode.opacity ?? 1) <= 0.001)) continue;
      const box = this._resolvePlaneLocalBox(plane, effStage, safeT);
      if (box.x < minX) minX = box.x;
      if (box.y < minY) minY = box.y;
      if (box.x + box.width > maxX) maxX = box.x + box.width;
      if (box.y + box.height > maxY) maxY = box.y + box.height;
    }

    if (!Number.isFinite(minX)) {
      return {
        x: normZero(-this.width * 0.5),
        y: normZero(-this.height * 0.5),
        width: normZero(this.width),
        height: normZero(this.height),
      };
    }

    return {
      x: normZero(minX),
      y: normZero(minY),
      width: normZero(Math.max(0, maxX - minX)),
      height: normZero(Math.max(0, maxY - minY)),
    };
  }

  getScreenBounds(camera, width = LAYOUT.width, height = LAYOUT.height, t = 0) {
    const safeT = Number.isFinite(t) ? t : 0;
    const effectiveParallax = this.getEffectiveParallax();
    const camMat = camera
      ? camera.getTransformMatrix(width, height, safeT, effectiveParallax)
      : [1, 0, 0, 1, width * 0.5, height * 0.5];
    const screenMat = mulMatrix(camMat, this.getWorldMatrix());

    const lb = this.getLocalBounds(safeT, camera ? { camera } : this._stage);
    const lx = lb.x ?? 0;
    const ly = lb.y ?? 0;
    const lw = lb.width ?? 0;
    const lh = lb.height ?? 0;

    const p1 = transformPoint(screenMat, lx, ly);
    const p2 = transformPoint(screenMat, lx + lw, ly);
    const p3 = transformPoint(screenMat, lx + lw, ly + lh);
    const p4 = transformPoint(screenMat, lx, ly + lh);

    const minX = Math.min(p1.x, p2.x, p3.x, p4.x);
    const minY = Math.min(p1.y, p2.y, p3.y, p4.y);
    const maxX = Math.max(p1.x, p2.x, p3.x, p4.x);
    const maxY = Math.max(p1.y, p2.y, p3.y, p4.y);

    return {
      x: normZero(minX),
      y: normZero(minY),
      width: normZero(Math.max(0, maxX - minX)),
      height: normZero(Math.max(0, maxY - minY)),
    };
  }

  getAuditSubBounds(frame = 0) {
    if (!this.visible || this.opacity <= 0.001) return [];
    const safeFrame = Number.isFinite(frame) ? frame : 0;
    const effFps = Number.isFinite(this._stage?.fps) && this._stage.fps > 0 ? this._stage.fps : this.fps;
    const t = safeFrame / effFps;
    const worldMat = this.getWorldMatrix();

    const clipMinX = -this.width * 0.5;
    const clipMaxX = this.width * 0.5;
    const clipMinY = -this.height * 0.5;
    const clipMaxY = this.height * 0.5;

    const out = [];
    for (const plane of this.planes) {
      if (!plane || plane.visible === false || plane.opacity <= 0.001) continue;
      const pNode = this._planeNodes.get(plane.id);
      if (pNode && (pNode.visible === false || (pNode.opacity ?? 1) <= 0.001)) continue;
      const box = this._resolvePlaneLocalBox(plane, this._stage, t);
      let x0 = box.x;
      let y0 = box.y;
      let x1 = box.x + box.width;
      let y1 = box.y + box.height;

      if (this.clipToBounds) {
        x0 = Math.max(x0, clipMinX);
        y0 = Math.max(y0, clipMinY);
        x1 = Math.min(x1, clipMaxX);
        y1 = Math.min(y1, clipMaxY);
        if (x1 <= x0 || y1 <= y0) continue;
      }

      const p1 = transformPoint(worldMat, x0, y0);
      const p2 = transformPoint(worldMat, x1, y0);
      const p3 = transformPoint(worldMat, x1, y1);
      const p4 = transformPoint(worldMat, x0, y1);

      const minX = Math.min(p1.x, p2.x, p3.x, p4.x);
      const minY = Math.min(p1.y, p2.y, p3.y, p4.y);
      const maxX = Math.max(p1.x, p2.x, p3.x, p4.x);
      const maxY = Math.max(p1.y, p2.y, p3.y, p4.y);

      out.push({
        id: `${this.id}_${plane.id}`,
        kind: 'media-plane',
        depth: plane.depth,
        x: normZero(minX),
        y: normZero(minY),
        width: normZero(Math.max(0, maxX - minX)),
        height: normZero(Math.max(0, maxY - minY)),
      });
    }
    return out;
  }

  _applyPlaneMask(ctx, plane) {
    const mask = plane.mask;
    if (!mask) return;
    ctx.beginPath();
    if (mask.type === 'rect') {
      const mw = mask.width ?? plane.width;
      const mh = mask.height ?? plane.height;
      ctx.rect(mask.x - mw * 0.5, mask.y - mh * 0.5, mw, mh);
    } else if (mask.type === 'circle') {
      const r = mask.radius ?? Math.min(plane.width, plane.height) * 0.5;
      traceEllipseOrCircle(ctx, mask.x, mask.y, r, r);
    } else if (mask.type === 'ellipse') {
      const rx = mask.rx ?? plane.width * 0.5;
      const ry = mask.ry ?? plane.height * 0.5;
      traceEllipseOrCircle(ctx, mask.x, mask.y, rx, ry);
    }
    ctx.clip();
  }

  draw(ctx, t = 0, stage = null) {
    if (!ctx || this.width <= 0 || this.height <= 0) return;
    const safeT = Number.isFinite(t) ? t : 0;
    const hw = this.width * 0.5;
    const hh = this.height * 0.5;

    ctx.save();
    if (this.clipToBounds) {
      ctx.beginPath();
      ctx.rect(-hw, -hh, this.width, this.height);
      ctx.clip();
    }

    const sortedPlanes = this.planes
      .slice()
      .sort((a, b) => (b.depth - a.depth) || (a.order - b.order));

    for (const plane of sortedPlanes) {
      if (!plane || plane.visible === false || plane.opacity <= 0.001) continue;

      const { dx, dy } = this._computePlaneParallaxOffset(plane, stage, safeT);
      const pMedia = this._planeMediaMap.get(plane.id) ?? null;
      const pNode = this._planeNodes.get(plane.id) ?? null;

      ctx.save();
      ctx.translate(plane.x + dx, plane.y + dy);

      if (plane.opacity < 1) {
        ctx.globalAlpha = (ctx.globalAlpha ?? 1) * clamp(plane.opacity, 0, 1);
      }

      if (plane.mask) {
        this._applyPlaneMask(ctx, plane);
      }

      if (plane.blurPx > 0 && 'filter' in ctx) {
        ctx.filter = `blur(${plane.blurPx}px)`;
      }

      if (pMedia) {
        pMedia.draw(ctx, safeT, stage);
      }

      if (pNode) {
        if (typeof pNode.render === 'function') {
          pNode.render(ctx, safeT, stage ?? this._stage);
        } else if (typeof pNode.draw === 'function') {
          pNode.draw(ctx, safeT, stage ?? this._stage);
        }
      }

      if (!pMedia && !pNode) {
        const pw = plane.width;
        const ph = plane.height;
        if (pw > 0 && ph > 0) {
          ctx.fillStyle = PALETTE.bgElevated;
          ctx.fillRect(-pw * 0.5, -ph * 0.5, pw, ph);
          if (plane.borderWidth > 0) {
            ctx.strokeStyle = plane.borderColor;
            ctx.lineWidth = plane.borderWidth;
            ctx.strokeRect(-pw * 0.5 + 0.5, -ph * 0.5 + 0.5, Math.max(0, pw - 1), Math.max(0, ph - 1));
          }
        }
      } else if (!pMedia && plane.borderWidth > 0) {
        const pw = plane.width;
        const ph = plane.height;
        if (pw > 0 && ph > 0) {
          ctx.strokeStyle = plane.borderColor;
          ctx.lineWidth = plane.borderWidth;
          ctx.strokeRect(-pw * 0.5 + 0.5, -ph * 0.5 + 0.5, Math.max(0, pw - 1), Math.max(0, ph - 1));
        }
      }

      ctx.restore();
    }

    if (this.showBorder && this.borderWidth > 0) {
      ctx.strokeStyle = this.borderColor;
      ctx.lineWidth = this.borderWidth;
      ctx.strokeRect(-hw + 0.5, -hh + 0.5, Math.max(0, this.width - 1), Math.max(0, this.height - 1));
    }

    ctx.restore();
  }
}

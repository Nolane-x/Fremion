/**
 * Cinema Optics & Impact Primitives
 * - ImpactFrameFX + scheduleImpactFrames: Alan Becker-style 1-2 frame polarity inversion & radial speed-lines
 * - ShutterMotionBlur: Remotion 180-deg shutter temporal accumulation & directional velocity blur
 * - ZoomedLens: Manim-style crisp vector inset magnifier with reticle, tether & recursion guard
 * - ShowPassingFlash + showPassingFlash: Manim-style arc-length subcurve highlight sweep
 * - Re-exports TRANSITION_PRESETS from core/composition.js
 */

import { Node, deepClone, mulMatrix, invertMatrix, transformPoint, normalizeClipRect } from '../core/node.js';
import { PALETTE, LAYOUT } from '../core/palette.js';
import { clamp } from '../core/easing.js';
import { createPrng, deriveSeed } from '../core/prng.js';
import { VectorPath } from './vector-path.js';
import { hitStop } from './motion-fx.js';

export { TRANSITION_PRESETS } from '../core/composition.js';

const BLUR_PHASES = new Set(['center', 'trailing']);
const BLUR_MODES = new Set(['accumulation', 'directional']);
const FPS_STEP_MODES = new Set(['quantized', 'pre-quantize', 'substep-velocity']);
const LENS_SHAPES = new Set(['circle', 'rounded']);

function toFiniteNumber(val, fallback) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function snapshotNodeHierarchyStates(timeline, extraNodes = []) {
  const seen = new Set();
  const snapshots = [];

  const captureObj = (obj) => {
    if (!obj || typeof obj !== 'object' || seen.has(obj)) return;
    seen.add(obj);
    const snap = {};
    for (const [k, v] of Object.entries(obj)) {
      if (k.startsWith('_') || k === 'children' || k === 'parent' || typeof v === 'function') continue;
      if (k === 'value' && obj._valueSignal != null) continue;
      const cloned = deepClone(v);
      if (cloned !== undefined || v === undefined) {
        snap[k] = cloned;
      }
    }
    snapshots.push({ obj, snap });
    if (Array.isArray(obj.children)) {
      for (const ch of obj.children) captureObj(ch);
    }
  };

  if (timeline) {
    if (timeline._rootNodes) {
      for (const root of timeline._rootNodes) captureObj(root);
    }
    if (timeline._cameras) {
      for (const cam of timeline._cameras) captureObj(cam);
    }
    if (timeline._targets) {
      for (const target of timeline._targets) captureObj(target);
    }
  }
  for (const node of extraNodes) {
    captureObj(node);
  }
  return snapshots;
}

function restoreNodeHierarchyStates(snapshots) {
  for (const { obj, snap } of snapshots) {
    for (const [k, v] of Object.entries(snap)) {
      if (k === 'value' && obj._valueSignal != null) continue;
      obj[k] = v && typeof v === 'object' ? deepClone(v) : v;
    }
  }
}

function traceRoundedRect(ctx, x, y, w, h, r) {
  const rad = clamp(r, 0, Math.min(w, h) * 0.5);
  ctx.beginPath();
  if (rad <= 1e-6) {
    ctx.rect(x, y, w, h);
    return;
  }
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

export class ImpactFrameFX extends Node {
  constructor(opts = {}) {
    super({
      idPrefix: 'impact_fx',
      parallax: opts.parallax ?? 0,
      ...opts,
      meta: {
        isBackdrop: true,
        allowOverlap: true,
        allowSafeMargin: true,
        ...(opts.meta || {}),
      },
    });

    const startFrame = opts.startFrame ?? 0;
    if (typeof startFrame !== 'number' || !Number.isFinite(startFrame) || startFrame < 0) {
      throw new RangeError(`ImpactFrameFX startFrame must be >= 0, got ${startFrame}`);
    }
    this.startFrame = Math.round(startFrame);

    const durationFrames = opts.durationFrames ?? 2;
    if (typeof durationFrames !== 'number' || !Number.isFinite(durationFrames) || durationFrames < 1) {
      throw new RangeError(`ImpactFrameFX durationFrames must be >= 1, got ${durationFrames}`);
    }
    this.durationFrames = Math.round(durationFrames);

    this.origin = {
      x: toFiniteNumber(opts.origin?.x, 0),
      y: toFiniteNumber(opts.origin?.y, 0),
    };

    const rayCount = opts.rayCount ?? 36;
    if (typeof rayCount !== 'number' || !Number.isFinite(rayCount) || rayCount < 0) {
      throw new RangeError(`ImpactFrameFX rayCount must be >= 0, got ${rayCount}`);
    }
    this.rayCount = Math.round(rayCount);

    this.innerRadius = Math.max(0, toFiniteNumber(opts.innerRadius, 90));
    this.outerRadius = Math.max(this.innerRadius + 1, toFiniteNumber(opts.outerRadius, 1200));
    this.width = Math.max(1, toFiniteNumber(opts.width, LAYOUT.width));
    this.height = Math.max(1, toFiniteNumber(opts.height, LAYOUT.height));

    const insetMargin = opts.insetMargin ?? 6;
    if (typeof insetMargin !== 'number' || !Number.isFinite(insetMargin) || insetMargin < 0) {
      throw new RangeError(`ImpactFrameFX insetMargin must be >= 0, got ${insetMargin}`);
    }
    this.insetMargin = insetMargin;

    this.invertFlashColor = opts.invertFlashColor ?? PALETTE.inkPure;
    this.darkFlashColor = opts.darkFlashColor ?? PALETTE.bg;
    this.seed = opts.seed ?? 1337;
    this.overlay = opts.overlay ?? true;
    this.invertWorld = opts.invertWorld ?? true;
  }

  getLocalBounds() {
    const m = Math.max(0, this.insetMargin);
    const w = Math.max(0, this.width - 2 * m);
    const h = Math.max(0, this.height - 2 * m);
    return {
      x: -this.width * 0.5 + m,
      y: -this.height * 0.5 + m,
      width: w,
      height: h,
    };
  }

  getActiveInvertState(t = 0, stage = null) {
    if (!this.visible || this.opacity <= 0.001) {
      return { active: false, localIdx: -1, phase: 'inactive' };
    }
    const fps = stage?.fps ?? LAYOUT.fps;
    const frame = Math.round((Number.isFinite(t) ? t : 0) * fps);
    if (frame < this.startFrame || frame >= this.startFrame + this.durationFrames) {
      return { active: false, localIdx: -1, phase: 'inactive' };
    }
    const localIdx = frame - this.startFrame;
    return {
      active: true,
      localIdx,
      phase: localIdx === 0 ? 'bright-invert' : 'dark-recovery',
    };
  }

  isActiveAtTime(t, stage = null) {
    return this.getActiveInvertState(t, stage).active;
  }

  draw(ctx, t = 0, stage = null) {
    const state = this.getActiveInvertState(t, stage);
    if (!state.active) {
      return;
    }

    const m = Math.max(0, this.insetMargin);
    const rx = -this.width * 0.5 + m;
    const ry = -this.height * 0.5 + m;
    const rw = Math.max(0, this.width - 2 * m);
    const rh = Math.max(0, this.height - 2 * m);
    if (rw <= 0 || rh <= 0) return;

    const localIdx = state.localIdx;
    const isBrightInvert = localIdx === 0;
    const bgFill = isBrightInvert ? this.invertFlashColor : this.darkFlashColor;
    const rayFill = isBrightInvert ? this.darkFlashColor : this.invertFlashColor;
    const ox = toFiniteNumber(this.origin?.x, 0);
    const oy = toFiniteNumber(this.origin?.y, 0);

    ctx.save();
    ctx.beginPath();
    ctx.rect(rx, ry, rw, rh);
    ctx.clip();

    if (localIdx >= 2) {
      ctx.globalAlpha *= Math.max(0.2, 1 - (localIdx - 1) * 0.35);
    }

    if (this.invertWorld && this.blendMode === 'source-over') {
      ctx.save();
      ctx.globalCompositeOperation = isBrightInvert ? 'difference' : 'destination-over';
      ctx.fillStyle = bgFill;
      ctx.fillRect(rx, ry, rw, rh);
      ctx.restore();
      ctx.globalCompositeOperation = 'source-over';
    } else {
      ctx.fillStyle = bgFill;
      ctx.fillRect(rx, ry, rw, rh);
    }

    if (this.rayCount > 0) {
      const prng = createPrng(deriveSeed(this.seed, `impact_rays_${localIdx}`));
      ctx.fillStyle = rayFill;
      for (let i = 0; i < this.rayCount; i++) {
        const angle = (i / this.rayCount) * Math.PI * 2 + prng.float(-0.08, 0.08);
        const r0 = this.innerRadius * prng.float(0.75, 1.35);
        const r1 = Math.max(r0 + 24, this.outerRadius * prng.float(0.85, 1.15));
        const halfSpread = prng.float(0.008, 0.032);

        const tipX = ox + Math.cos(angle) * r0;
        const tipY = oy + Math.sin(angle) * r0;
        const a1 = angle - halfSpread;
        const a2 = angle + halfSpread;
        ctx.beginPath();
        ctx.moveTo(tipX, tipY);
        ctx.lineTo(ox + Math.cos(a1) * r1, oy + Math.sin(a1) * r1);
        ctx.lineTo(ox + Math.cos(a2) * r1, oy + Math.sin(a2) * r1);
        ctx.closePath();
        ctx.fill();
      }
    }

    if (localIdx >= 2 && typeof ctx.arc === 'function') {
      ctx.strokeStyle = rayFill;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(ox, oy, this.innerRadius * (1 + (localIdx - 1) * 0.45), 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.restore();
  }
}

export function scheduleImpactFrames(timeline, fxNode, opts = {}) {
  if (!timeline || typeof timeline.evaluateTime !== 'function') {
    throw new TypeError('scheduleImpactFrames requires a Timeline instance');
  }
  if (!fxNode || typeof fxNode !== 'object') {
    throw new TypeError('scheduleImpactFrames requires an ImpactFrameFX node');
  }

  const fps = toFiniteNumber(timeline.fps, 60) > 0 ? toFiniteNumber(timeline.fps, 60) : 60;
  const at = opts.at !== undefined ? Math.max(0, toFiniteNumber(opts.at, 0)) : timeline.cursor;

  fxNode.startFrame = Math.max(0, Math.round(at * fps));
  if (opts.durationFrames !== undefined) {
    if (!Number.isFinite(opts.durationFrames) || opts.durationFrames < 1) {
      throw new RangeError(`scheduleImpactFrames durationFrames must be >= 1, got ${opts.durationFrames}`);
    }
    fxNode.durationFrames = Math.round(opts.durationFrames);
  }
  timeline.registerTarget(fxNode);

  const hitStopFrames = opts.hitStopFrames ?? 2;
  if (hitStopFrames > 0) {
    hitStop(timeline, hitStopFrames, { at, shift: opts.shift });
  }

  if (opts.camera && typeof timeline.impact === 'function') {
    timeline.impact(opts.camera, {
      at,
      trauma: opts.trauma,
      duration: opts.shakeDuration ?? opts.duration,
      sfx: false,
    });
  }

  if (opts.sfx !== false && typeof timeline.sfx === 'function') {
    timeline.sfx(opts.sfx ?? 'impact', at);
  }

  return timeline;
}

export class ShutterMotionBlur extends Node {
  constructor(opts = {}) {
    super({ idPrefix: 'shutter_blur', ...opts });

    const shutterAngle = opts.shutterAngle ?? 180;
    if (typeof shutterAngle !== 'number' || !Number.isFinite(shutterAngle) || shutterAngle <= 0 || shutterAngle > 360) {
      throw new RangeError(`ShutterMotionBlur shutterAngle must be in (0, 360], got ${shutterAngle}`);
    }
    this.shutterAngle = shutterAngle;

    const samples = opts.samples ?? 7;
    if (!Number.isInteger(samples) || samples < 1 || samples > 16) {
      throw new RangeError(`ShutterMotionBlur samples must be an integer in [1, 16], got ${samples}`);
    }
    this.samples = samples;

    const shutterPhase = opts.shutterPhase ?? 'center';
    if (!BLUR_PHASES.has(shutterPhase)) {
      throw new RangeError(`ShutterMotionBlur shutterPhase must be 'center' or 'trailing', got "${shutterPhase}"`);
    }
    this.shutterPhase = shutterPhase;

    const mode = opts.mode ?? 'accumulation';
    if (!BLUR_MODES.has(mode)) {
      throw new RangeError(`ShutterMotionBlur mode must be 'accumulation' or 'directional', got "${mode}"`);
    }
    this.mode = mode;

    const fpsStepMode = opts.fpsStepMode ?? 'substep-velocity';
    if (!FPS_STEP_MODES.has(fpsStepMode)) {
      throw new RangeError(
        `ShutterMotionBlur fpsStepMode must be 'quantized', 'pre-quantize', or 'substep-velocity', got "${fpsStepMode}"`,
      );
    }
    this.fpsStepMode = fpsStepMode;

    this.enabled = opts.enabled ?? true;
    this.velocity = opts.velocity ? { x: toFiniteNumber(opts.velocity.x ?? opts.velocity.vx, 0), y: toFiniteNumber(opts.velocity.y ?? opts.velocity.vy, 0) } : null;

    this._timeline = opts.timeline ?? null;
    this._composition = opts.composition ?? null;
    this._compositionCtx = opts.compositionCtx ?? null;
    this._evaluate = typeof opts.evaluate === 'function' ? opts.evaluate : null;
    this._targets = Array.isArray(opts.targets) ? [...opts.targets] : [];
    this._createCanvas = typeof opts.createCanvas === 'function' ? opts.createCanvas : null;
    this._scratchCanvas = null;
    this._accumCanvas = null;
    this._evaluatingSubsample = false;
  }

  get timeline() {
    return this._timeline;
  }

  set timeline(v) {
    this._timeline = v ?? null;
  }

  get targets() {
    return this._targets;
  }

  set targets(v) {
    this._targets = Array.isArray(v) ? [...v] : [];
  }

  _getRenderTargets() {
    if (this._targets.length === 0) return this.children;
    if (this.children.length === 0) return this._targets;
    const merged = [...this._targets];
    const seen = new Set(merged);
    for (const child of this.children) {
      if (!seen.has(child)) {
        seen.add(child);
        merged.push(child);
      }
    }
    return merged;
  }

  _createScratchSurface(width, height) {
    let canvas = null;
    if (this._createCanvas) {
      canvas = this._createCanvas(width, height);
    } else if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
    } else if (typeof OffscreenCanvas !== 'undefined') {
      canvas = new OffscreenCanvas(width, height);
    }
    if (canvas) {
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
    }
    return canvas;
  }

  _getScratchCanvas(width, height) {
    if (this._scratchCanvas && this._scratchCanvas.width === width && this._scratchCanvas.height === height) {
      return this._scratchCanvas;
    }
    const canvas = this._createScratchSurface(width, height);
    if (canvas) this._scratchCanvas = canvas;
    return canvas;
  }

  _getAccumCanvas(width, height) {
    if (this._accumCanvas && this._accumCanvas.width === width && this._accumCanvas.height === height) {
      return this._accumCanvas;
    }
    const canvas = this._createScratchSurface(width, height);
    if (canvas) this._accumCanvas = canvas;
    return canvas;
  }

  _collectFpsStepNodes(renderTargets, stage) {
    const saved = new Map();
    if (this.fpsStep != null) {
      saved.set(this, this.fpsStep);
    }
    const visitDown = (node) => {
      if (!node || saved.has(node)) return;
      if (node.fpsStep != null) {
        saved.set(node, node.fpsStep);
      }
      if (Array.isArray(node.children)) {
        for (const ch of node.children) visitDown(ch);
      }
    };
    for (const target of renderTargets) {
      visitDown(target);
      let anc = target?.parent;
      while (anc && anc !== stage?.root && anc !== stage?.hud) {
        if (!saved.has(anc) && anc.fpsStep != null) {
          saved.set(anc, anc.fpsStep);
        }
        anc = anc.parent;
      }
    }
    return saved;
  }

  _getQuantizedTargets(renderTargets, fps) {
    const quantized = new Set();
    for (const target of renderTargets) {
      if (!target) continue;
      const effStep = typeof target.getEffectiveFpsStep === 'function'
        ? target.getEffectiveFpsStep()
        : (target.fpsStep ?? this.fpsStep);
      if (typeof effStep === 'number' && Number.isFinite(effStep) && effStep > 0 && effStep < fps) {
        quantized.add(target);
      }
    }
    return quantized;
  }

  _computeSampleTimes(t, fps) {
    const windowSec = (this.shutterAngle / 360) / fps;
    const times = new Array(this.samples);
    for (let i = 0; i < this.samples; i++) {
      if (this.shutterPhase === 'trailing') {
        times[i] = t - (1 - (i + 0.5) / this.samples) * windowSec;
      } else {
        times[i] = t + ((i + 0.5) / this.samples - 0.5) * windowSec;
      }
    }
    return times;
  }

  _applyLocalTransform(ctx) {
    ctx.translate(this.x, this.y);
    if (this.rotation !== 0) ctx.rotate(this.rotation);
    if (this.scaleX !== 1 || this.scaleY !== 1) ctx.scale(this.scaleX, this.scaleY);
    if (this.clipRect) {
      const cr = normalizeClipRect(this.clipRect);
      ctx.beginPath();
      ctx.rect(cr.x, cr.y, cr.width, cr.height);
      ctx.clip();
    }
  }

  _renderPassThrough(ctx, t, stage) {
    const renderTargets = this._getRenderTargets();
    ctx.save();
    ctx.globalAlpha *= clamp(this.opacity, 0, 1);
    this._applyLocalTransform(ctx);

    ctx.save();
    if (this.blendMode && this.blendMode !== 'source-over') {
      ctx.globalCompositeOperation = this.blendMode;
    }
    if (this.glowColor && this.glowBlur > 0) {
      ctx.shadowColor = this.glowColor;
      ctx.shadowBlur = this.glowBlur;
    }
    this.draw(ctx, t, stage);
    ctx.restore();

    if (renderTargets.length > 0) {
      const sorted = renderTargets.slice().sort((a, b) => a.zIndex - b.zIndex);
      for (const target of sorted) {
        target.render(ctx, t, stage);
      }
    }
    ctx.restore();
  }

  getLocalBounds() {
    const renderTargets = this._getRenderTargets();
    if (renderTargets.length === 0) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const target of renderTargets) {
      if (!target || target.visible === false || typeof target.getLocalBounds !== 'function') continue;
      const lb = target.getLocalBounds();
      if (!lb || (lb.width <= 0 && lb.height <= 0)) continue;
      const m = target.getLocalMatrix();
      const corners = [
        transformPoint(m, lb.x, lb.y),
        transformPoint(m, lb.x + lb.width, lb.y),
        transformPoint(m, lb.x + lb.width, lb.y + lb.height),
        transformPoint(m, lb.x, lb.y + lb.height),
      ];
      for (const p of corners) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
    }
    if (!Number.isFinite(minX)) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }

  render(ctx, t = 0, stage = null) {
    if (!this.visible || this.opacity <= 0.001) return;
    const activeFilter = typeof stage?._activeNodeFilter === 'function' ? stage._activeNodeFilter : null;
    if (activeFilter && !activeFilter(this)) return;

    if (this._evaluatingSubsample || !this.enabled || this.samples <= 1) {
      this._renderPassThrough(ctx, t, stage);
      return;
    }

    const renderTargets = this._getRenderTargets();
    if (renderTargets.length === 0) {
      this._renderPassThrough(ctx, t, stage);
      return;
    }

    const fps = toFiniteNumber(stage?.fps ?? this._timeline?.fps, LAYOUT.fps);
    const safeT = Number.isFinite(t) ? t : 0;
    const baseFrame = Math.round(safeT * fps);
    const sampleTimes = this._computeSampleTimes(safeT, fps);
    const hasTimeline = Boolean(this._timeline && typeof this._timeline.evaluateTime === 'function');
    const comp = this._composition ?? stage?._composition ?? null;
    const compCtx = this._compositionCtx ?? stage?._compositionCtx ?? null;
    const isCoreComposition = Boolean(
      comp && (typeof comp.evaluateFrame === 'function' || Object.hasOwn(comp, '_evaluate'))
    );
    const resolvedCompCtx = compCtx ?? (
      isCoreComposition && stage
        ? {
            stage,
            camera: stage.camera ?? null,
            timeline: this._timeline ?? null,
            fps,
            width: stage.width ?? LAYOUT.width,
            height: stage.height ?? LAYOUT.height,
            props: comp._resolvedProps ?? comp.defaultProps ?? {},
          }
        : null
    );

    const evaluateSubsampleAt = (ti) => {
      if (hasTimeline) {
        this._timeline.evaluateTime(ti);
      }
      const subFrame = Math.round(ti * fps);
      if (this._evaluate) {
        this._evaluate(ti, { t: ti, frame: subFrame, fps, stage, timeline: this._timeline });
      }
      if (comp) {
        if (typeof comp.evaluateTime === 'function') {
          comp.evaluateTime(ti, compCtx);
        } else if (isCoreComposition) {
          if (Array.isArray(compCtx?.sequences)) {
            for (const seq of compCtx.sequences) seq.applyFrame(subFrame);
          }
          if (Array.isArray(compCtx?.series)) {
            for (const ser of compCtx.series) ser.applyFrame(subFrame);
          }
          if (typeof comp._evaluate === 'function') {
            comp._evaluate(subFrame, resolvedCompCtx);
          }
        } else if (typeof comp.evaluate === 'function') {
          comp.evaluate(ti, compCtx);
        }
      }
    };

    const restoreBaseEvaluation = () => {
      if (hasTimeline) {
        this._timeline.evaluateFrame(baseFrame);
      }
      if (this._evaluate) {
        this._evaluate(baseFrame / fps, {
          t: baseFrame / fps,
          frame: baseFrame,
          fps,
          stage,
          timeline: this._timeline,
        });
      }
      if (comp) {
        if (typeof comp.evaluateTime === 'function') {
          comp.evaluateTime(baseFrame / fps, compCtx);
        } else if (isCoreComposition) {
          if (compCtx && typeof comp.evaluate === 'function') {
            comp.evaluate(baseFrame, compCtx);
          } else {
            if (Array.isArray(compCtx?.sequences)) {
              for (const seq of compCtx.sequences) seq.applyFrame(baseFrame);
            }
            if (Array.isArray(compCtx?.series)) {
              for (const ser of compCtx.series) ser.applyFrame(baseFrame);
            }
            if (typeof comp._evaluate === 'function') {
              comp._evaluate(baseFrame, resolvedCompCtx);
            }
          }
        } else if (typeof comp.evaluate === 'function') {
          comp.evaluate(baseFrame / fps, compCtx);
        }
      }
    };

    if (this.mode === 'accumulation' && (hasTimeline || this._evaluate || comp)) {
      const W = stage?.width ?? LAYOUT.width;
      const H = stage?.height ?? LAYOUT.height;
      const subCanvas = this._getScratchCanvas(W, H);
      const subCtx = subCanvas && typeof subCanvas.getContext === 'function' ? subCanvas.getContext('2d') : null;
      const accumCanvas = subCtx ? this._getAccumCanvas(W, H) : null;
      const accumCtx = accumCanvas && typeof accumCanvas.getContext === 'function' ? accumCanvas.getContext('2d') : null;
      const canCompositeFullStage = Boolean(
        subCtx
        && accumCtx
        && typeof accumCtx.drawImage === 'function'
        && typeof ctx.drawImage === 'function'
        && typeof ctx.setTransform === 'function'
      );

      const wasEvaluatedAtBase = hasTimeline
        ? (typeof this._timeline._lastEvaluatedTime === 'number'
          && Math.abs(this._timeline._lastEvaluatedTime - baseFrame / (this._timeline.fps || fps)) < 1e-6)
        : true;
      const preSnapshot = wasEvaluatedAtBase
        ? snapshotNodeHierarchyStates(this._timeline, [this, stage?.root, stage?.hud, stage?.camera, ...renderTargets])
        : null;
      const outerOpacity = clamp(this.opacity, 0, 1);

      const fpsStepNodes = this._collectFpsStepNodes(renderTargets, stage);
      const quantizedTargets = this._getQuantizedTargets(renderTargets, fps);
      const hasQuantized = fpsStepNodes.size > 0 || quantizedTargets.size > 0;
      const usePreQuantize = this.fpsStepMode === 'pre-quantize' && hasQuantized;
      const useSubstepVelocity = this.fpsStepMode === 'substep-velocity' && hasQuantized;

      const suspendFpsSteps = () => {
        for (const node of fpsStepNodes.keys()) {
          node.fpsStep = null;
          if (node._initialState && Object.hasOwn(node._initialState, 'fpsStep')) {
            node._initialState.fpsStep = null;
          }
        }
      };
      const restoreFpsSteps = () => {
        for (const [node, step] of fpsStepNodes.entries()) {
          node.fpsStep = step;
          if (node._initialState && Object.hasOwn(node._initialState, 'fpsStep')) {
            node._initialState.fpsStep = step;
          }
        }
      };

      const velocities = new Map();
      const quantizedPoses = new Map();
      let allTargetsQuantized = false;

      this._evaluatingSubsample = true;
      try {
        if (useSubstepVelocity) {
          const dt = Math.max(1e-4, 0.5 / fps);
          const tMinus = Math.max(0, safeT - dt);
          const tPlus = safeT + dt;
          const spanDt = Math.max(1e-9, tPlus - tMinus);

          suspendFpsSteps();
          try {
            const posMinus = new Map();
            evaluateSubsampleAt(tMinus);
            for (const target of renderTargets) {
              posMinus.set(target, { x: target.x, y: target.y, rotation: target.rotation });
            }
            evaluateSubsampleAt(tPlus);
            for (const target of renderTargets) {
              const p0 = posMinus.get(target) || { x: target.x, y: target.y, rotation: target.rotation };
              velocities.set(target, {
                vx: (target.x - p0.x) / spanDt,
                vy: (target.y - p0.y) / spanDt,
                vRot: (target.rotation - p0.rotation) / spanDt,
              });
            }
          } finally {
            restoreFpsSteps();
          }

          // Evaluate quantized pose at base timestamp safeT
          evaluateSubsampleAt(safeT);
          for (const target of quantizedTargets) {
            quantizedPoses.set(target, { x: target.x, y: target.y, rotation: target.rotation });
          }
          allTargetsQuantized = quantizedTargets.size === renderTargets.length;
        } else if (usePreQuantize) {
          suspendFpsSteps();
        }

        const renderTargetsAtSample = (targetCtx, ti) => {
          const sorted = renderTargets.slice().sort((a, b) => a.zIndex - b.zIndex);
          const offsetT = ti - safeT;
          for (const target of sorted) {
            if (useSubstepVelocity && quantizedTargets.has(target)) {
              const qPose = quantizedPoses.get(target) || { x: target.x, y: target.y, rotation: target.rotation };
              const v = velocities.get(target) || { vx: 0, vy: 0, vRot: 0 };
              const savedX = target.x;
              const savedY = target.y;
              const savedRot = target.rotation;
              target.x = qPose.x + v.vx * offsetT;
              target.y = qPose.y + v.vy * offsetT;
              target.rotation = qPose.rotation + v.vRot * offsetT;
              try {
                target.render(targetCtx, safeT, stage);
              } finally {
                target.x = savedX;
                target.y = savedY;
                target.rotation = savedRot;
              }
            } else {
              target.render(targetCtx, ti, stage);
            }
          }
        };

        if (canCompositeFullStage) {
          accumCtx.save();
          if (typeof accumCtx.setTransform === 'function') {
            accumCtx.setTransform(1, 0, 0, 1, 0, 0);
          }
          if (typeof accumCtx.clearRect === 'function') {
            accumCtx.clearRect(0, 0, W, H);
          }
          accumCtx.restore();

          for (let i = 0; i < sampleTimes.length; i++) {
            const ti = sampleTimes[i];
            if (!useSubstepVelocity || !allTargetsQuantized) {
              evaluateSubsampleAt(ti);
            }
            if (!this.visible || this.opacity <= 0.001) continue;

            subCtx.save();
            if (typeof subCtx.setTransform === 'function') {
              subCtx.setTransform(1, 0, 0, 1, 0, 0);
            }
            if (typeof subCtx.clearRect === 'function') {
              subCtx.clearRect(0, 0, W, H);
            }

            const renderTime = useSubstepVelocity && allTargetsQuantized ? safeT : ti;
            const parallax = this.getEffectiveParallax();
            if (stage?.camera) {
              stage.camera.applyTransform(subCtx, W, H, renderTime, parallax);
            } else {
              subCtx.translate(W * 0.5, H * 0.5);
            }
            if (this.parent && this.parent.id !== 'stage_root' && this.parent.id !== 'stage_hud') {
              const pm = this.parent.getWorldMatrix();
              subCtx.transform(pm[0], pm[1], pm[2], pm[3], pm[4], pm[5]);
            }
            this._applyLocalTransform(subCtx);

            renderTargetsAtSample(subCtx, ti);
            subCtx.restore();

            accumCtx.save();
            if (typeof accumCtx.setTransform === 'function') {
              accumCtx.setTransform(1, 0, 0, 1, 0, 0);
            }
            accumCtx.globalCompositeOperation = 'source-over';
            accumCtx.globalAlpha = 1 / (i + 1);
            accumCtx.drawImage(subCanvas, 0, 0);
            accumCtx.restore();
          }

          ctx.save();
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.globalAlpha *= outerOpacity;
          if (this.blendMode && this.blendMode !== 'source-over') {
            ctx.globalCompositeOperation = this.blendMode;
          }
          if (this.glowColor && this.glowBlur > 0) {
            ctx.shadowColor = this.glowColor;
            ctx.shadowBlur = this.glowBlur;
          }
          ctx.drawImage(accumCanvas, 0, 0);
          ctx.restore();
        } else {
          const baseAlpha = ctx.globalAlpha ?? 1;
          for (let i = 0; i < sampleTimes.length; i++) {
            const ti = sampleTimes[i];
            if (!useSubstepVelocity || !allTargetsQuantized) {
              evaluateSubsampleAt(ti);
            }
            if (!this.visible || this.opacity <= 0.001) continue;

            ctx.save();
            ctx.globalAlpha = baseAlpha * outerOpacity / sampleTimes.length;
            this._applyLocalTransform(ctx);
            renderTargetsAtSample(ctx, ti);
            ctx.restore();
          }
        }
      } finally {
        if (usePreQuantize) {
          restoreFpsSteps();
        }
        this._evaluatingSubsample = false;
        restoreBaseEvaluation();
        if (preSnapshot) restoreNodeHierarchyStates(preSnapshot);
      }
      return;
    }

    // Directional velocity blur mode (or timeline-less fallback)
    const deltas = new Map();
    if (hasTimeline) {
      const tFirst = sampleTimes[0];
      const tLast = sampleTimes[sampleTimes.length - 1];
      const wasEvaluatedAtBase = typeof this._timeline._lastEvaluatedTime === 'number'
        && Math.abs(this._timeline._lastEvaluatedTime - baseFrame / (this._timeline.fps || fps)) < 1e-6;
      const preSnapshot = wasEvaluatedAtBase
        ? snapshotNodeHierarchyStates(this._timeline, [this, stage?.root, stage?.hud, stage?.camera, ...renderTargets])
        : null;
      this._evaluatingSubsample = true;
      try {
        const startPos = new Map();
        this._timeline.evaluateTime(tFirst);
        for (const target of renderTargets) {
          startPos.set(target, { x: target.x, y: target.y, rotation: target.rotation });
        }
        this._timeline.evaluateTime(tLast);
        for (const target of renderTargets) {
          const p0 = startPos.get(target) || { x: target.x, y: target.y, rotation: target.rotation };
          deltas.set(target, {
            dx: target.x - p0.x,
            dy: target.y - p0.y,
            dRot: target.rotation - p0.rotation,
          });
        }
      } finally {
        this._evaluatingSubsample = false;
        this._timeline.evaluateFrame(baseFrame);
        if (preSnapshot) restoreNodeHierarchyStates(preSnapshot);
      }
    } else {
      const windowSec = (this.shutterAngle / 360) / fps;
      for (const target of renderTargets) {
        const vx = toFiniteNumber(this.velocity?.x ?? target.smear?.vx, 0);
        const vy = toFiniteNumber(this.velocity?.y ?? target.smear?.vy, 0);
        deltas.set(target, {
          dx: vx * windowSec,
          dy: vy * windowSec,
          dRot: 0,
        });
      }
    }

    const sorted = renderTargets.slice().sort((a, b) => a.zIndex - b.zIndex);
    ctx.save();
    ctx.globalAlpha *= clamp(this.opacity, 0, 1) / this.samples;
    this._applyLocalTransform(ctx);

    for (let i = 0; i < this.samples; i++) {
      const frac = this.shutterPhase === 'trailing'
        ? -(1 - (i + 0.5) / this.samples)
        : ((i + 0.5) / this.samples - 0.5);
      for (const target of sorted) {
        const d = deltas.get(target) || { dx: 0, dy: 0, dRot: 0 };
        ctx.save();
        if (d.dx !== 0 || d.dy !== 0) ctx.translate(d.dx * frac, d.dy * frac);
        if (d.dRot !== 0) ctx.rotate(d.dRot * frac);
        target.render(ctx, safeT, stage);
        ctx.restore();
      }
    }
    ctx.restore();
  }
}

export class ZoomedLens extends Node {
  constructor(opts = {}) {
    super({
      idPrefix: 'zoom_lens',
      parallax: opts.parallax ?? 0,
      ...opts,
    });

    const width = opts.width ?? 360;
    const height = opts.height ?? 240;
    if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0 ||
        typeof height !== 'number' || !Number.isFinite(height) || height <= 0) {
      throw new RangeError(`ZoomedLens dimensions must be > 0, got ${width}x${height}`);
    }
    this.width = width;
    this.height = height;

    const shape = opts.shape ?? 'rounded';
    if (!LENS_SHAPES.has(shape)) {
      throw new RangeError(`ZoomedLens shape must be 'circle' or 'rounded', got "${shape}"`);
    }
    this.shape = shape;
    this.borderRadius = Math.max(0, toFiniteNumber(opts.borderRadius, 16));

    const magnification = opts.magnification ?? 2.5;
    if (typeof magnification !== 'number' || !Number.isFinite(magnification) || magnification <= 0) {
      throw new RangeError(`ZoomedLens magnification must be > 0, got ${magnification}`);
    }
    this.magnification = magnification;

    this.sourceX = toFiniteNumber(opts.sourceX, 0);
    this.sourceY = toFiniteNumber(opts.sourceY, 0);
    this.borderColor = opts.borderColor ?? PALETTE.accentAmber;
    this.borderWidth = Math.max(0, toFiniteNumber(opts.borderWidth, 2));
    this.fillBg = opts.fillBg ?? PALETTE.bg;
    this.showReticle = opts.showReticle ?? true;
    this.reticleColor = opts.reticleColor ?? PALETTE.accentAmber;
    this.showTether = opts.showTether ?? true;
    this._sourceNodes = Array.isArray(opts.sourceNodes) ? [...opts.sourceNodes] : null;
    this._inZoomLensPass = false;
  }

  get sourceNodes() {
    return this._sourceNodes;
  }

  set sourceNodes(v) {
    this._sourceNodes = Array.isArray(v) ? [...v] : null;
  }

  _traceLensPath(ctx) {
    if (this.shape === 'circle') {
      const r = Math.min(this.width, this.height) * 0.5;
      ctx.beginPath();
      if (typeof ctx.arc === 'function') {
        ctx.arc(0, 0, r, 0, Math.PI * 2);
      } else {
        ctx.rect(-r, -r, r * 2, r * 2);
      }
      return;
    }
    traceRoundedRect(ctx, -this.width * 0.5, -this.height * 0.5, this.width, this.height, this.borderRadius);
  }

  _resolveSourceNodes(stage) {
    const raw = this._sourceNodes ?? stage?.root?.children ?? [];
    return raw
      .filter((n) => n && n !== this && !(n instanceof ZoomedLens) && n.meta?.skipInZoomLens !== true)
      .slice()
      .sort((a, b) => ((a.parallax ?? 1) - (b.parallax ?? 1)) || ((a.zIndex ?? 0) - (b.zIndex ?? 0)));
  }

  getLocalBounds() {
    return {
      x: -this.width * 0.5,
      y: -this.height * 0.5,
      width: this.width,
      height: this.height,
    };
  }

  draw(ctx, t = 0, stage = null) {
    if (this._inZoomLensPass || stage?._inZoomLensPass) return;

    const W = stage?.width ?? LAYOUT.width;
    const H = stage?.height ?? LAYOUT.height;
    const reticleW = this.width / this.magnification;
    const reticleH = this.height / this.magnification;

    // 1. Optional world-space reticle & connecting tether (drawn beneath lens fill)
    if (this.showReticle || this.showTether) {
      let worldToLens = null;
      if (stage?.camera) {
        const worldMat = stage.camera.getTransformMatrix(W, H, t, 1);
        const lensCamMat = stage.camera.getTransformMatrix(W, H, t, this.getEffectiveParallax());
        const lensScreenMat = mulMatrix(lensCamMat, this.getWorldMatrix());
        const invLens = invertMatrix(lensScreenMat);
        if (invLens) {
          worldToLens = mulMatrix(invLens, worldMat);
        }
      } else {
        worldToLens = [1, 0, 0, 1, -this.x, -this.y];
      }

      if (worldToLens) {
        const c = transformPoint(worldToLens, this.sourceX, this.sourceY);
        const p0 = transformPoint(worldToLens, this.sourceX - reticleW * 0.5, this.sourceY - reticleH * 0.5);
        const p1 = transformPoint(worldToLens, this.sourceX + reticleW * 0.5, this.sourceY - reticleH * 0.5);
        const p2 = transformPoint(worldToLens, this.sourceX + reticleW * 0.5, this.sourceY + reticleH * 0.5);
        const p3 = transformPoint(worldToLens, this.sourceX - reticleW * 0.5, this.sourceY + reticleH * 0.5);

        if (this.showTether) {
          ctx.save();
          ctx.strokeStyle = this.reticleColor;
          ctx.lineWidth = 1.25;
          ctx.globalAlpha *= 0.55;
          if (typeof ctx.setLineDash === 'function') ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.moveTo(c.x, c.y);
          ctx.lineTo(0, 0);
          ctx.stroke();
          ctx.restore();
        }
        if (this.showReticle) {
          ctx.save();
          ctx.strokeStyle = this.reticleColor;
          ctx.lineWidth = 1.5;
          if (typeof ctx.setLineDash === 'function') ctx.setLineDash([6, 4]);
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
          ctx.lineTo(p3.x, p3.y);
          ctx.closePath();
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    // 2. Clipped vector sub-render pass
    const candidates = this._resolveSourceNodes(stage);
    ctx.save();
    this._traceLensPath(ctx);
    ctx.fillStyle = this.fillBg;
    ctx.fill();
    ctx.clip();

    ctx.scale(this.magnification, this.magnification);
    ctx.translate(-this.sourceX, -this.sourceY);

    this._inZoomLensPass = true;
    if (stage) stage._inZoomLensPass = true;
    try {
      for (const src of candidates) {
        let ancestorVisible = true;
        let ancestorOpacity = 1;
        let curr = src.parent;
        while (curr) {
          if (curr.visible === false) {
            ancestorVisible = false;
            break;
          }
          ancestorOpacity *= clamp(curr.opacity ?? 1, 0, 1);
          if (ancestorOpacity <= 0.001) break;
          curr = curr.parent;
        }
        if (!ancestorVisible || ancestorOpacity <= 0.001) continue;

        const srcParallax = typeof src.getEffectiveParallax === 'function'
          ? src.getEffectiveParallax()
          : (src.parallax ?? 1);
        const hasParallaxOffset = Boolean(stage?.camera && srcParallax !== 1);
        const hasParentTransform = Boolean(
          src.parent && src.parent.id !== 'stage_root' && src.parent.id !== 'stage_hud',
        );
        const needsWrapper = ancestorOpacity < 1 || hasParallaxOffset || hasParentTransform;

        if (!needsWrapper) {
          src.render(ctx, t, stage);
          continue;
        }

        ctx.save();
        if (ancestorOpacity < 1) {
          ctx.globalAlpha *= ancestorOpacity;
        }
        if (hasParallaxOffset) {
          const worldCamMat = stage.camera.getTransformMatrix(W, H, t, 1);
          const invWorldCam = invertMatrix(worldCamMat);
          if (invWorldCam) {
            const srcCamMat = stage.camera.getTransformMatrix(W, H, t, srcParallax);
            const relCam = mulMatrix(invWorldCam, srcCamMat);
            ctx.transform(relCam[0], relCam[1], relCam[2], relCam[3], relCam[4], relCam[5]);
          }
        }
        if (hasParentTransform) {
          const pm = src.parent.getWorldMatrix();
          if (pm[0] !== 1 || pm[1] !== 0 || pm[2] !== 0 || pm[3] !== 1 || pm[4] !== 0 || pm[5] !== 0) {
            ctx.transform(pm[0], pm[1], pm[2], pm[3], pm[4], pm[5]);
          }
        }
        src.render(ctx, t, stage);
        ctx.restore();
      }
    } finally {
      this._inZoomLensPass = false;
      if (stage) stage._inZoomLensPass = false;
    }
    ctx.restore();

    // 3. Crisp lens bezel
    if (this.borderColor && this.borderWidth > 0) {
      ctx.save();
      this._traceLensPath(ctx);
      ctx.strokeStyle = this.borderColor;
      ctx.lineWidth = this.borderWidth;
      ctx.stroke();
      ctx.restore();
    }
  }
}

function resolveVectorPathInput(input) {
  if (input instanceof VectorPath) return input;
  if (typeof input === 'string') return new VectorPath({ d: input });
  if (Array.isArray(input)) return new VectorPath({ segments: input });
  return new VectorPath({ segments: [] });
}

export class ShowPassingFlash extends Node {
  constructor(opts = {}) {
    super({
      idPrefix: 'passing_flash',
      ...opts,
      meta: {
        allowOverlap: true,
        ...(opts.meta || {}),
      },
    });

    const source = opts.targetPath ?? opts.path ?? opts.d ?? opts.segments;
    this._targetPath = resolveVectorPathInput(source);
    this.progress = toFiniteNumber(opts.progress, 0);

    const flashWidth = opts.flashWidth ?? 0.22;
    if (typeof flashWidth !== 'number' || !Number.isFinite(flashWidth) || flashWidth <= 0 || flashWidth > 1) {
      throw new RangeError(`ShowPassingFlash flashWidth must be in (0, 1], got ${flashWidth}`);
    }
    this.flashWidth = flashWidth;

    this.color = opts.color ?? PALETTE.accentAmber;
    const baseStroke = this._targetPath?.strokeWidth ?? 2;
    this.strokeWidth = Math.max(0.5, toFiniteNumber(opts.strokeWidth, baseStroke + 2.5));
    this.glowBlur = Math.max(0, toFiniteNumber(opts.glowBlur, 12));
    this.byArcLength = Boolean(opts.byArcLength ?? true);
    this.lineCap = opts.lineCap ?? 'round';
    this.lineJoin = opts.lineJoin ?? 'round';
  }

  get targetPath() {
    return this._targetPath;
  }

  set targetPath(v) {
    this._targetPath = resolveVectorPathInput(v);
  }

  getWindow() {
    const p = clamp(toFiniteNumber(this.progress, 0), 0, 1);
    const start = -this.flashWidth + p * (1 + this.flashWidth);
    const end = start + this.flashWidth;
    return {
      t0: clamp(start, 0, 1),
      t1: clamp(end, 0, 1),
    };
  }

  getSubcurve() {
    if (!this._targetPath || this._targetPath.segments.length === 0) {
      return null;
    }
    const { t0, t1 } = this.getWindow();
    if (t1 <= t0 + 1e-12) {
      return null;
    }
    const sub = this._targetPath.subcurve(t0, t1, { byArcLength: this.byArcLength });
    if (!sub || sub.segments.length === 0) return null;
    sub.stroke = this.color;
    sub.fill = null;
    sub.strokeWidth = this.strokeWidth;
    sub.lineCap = this.lineCap;
    sub.lineJoin = this.lineJoin;
    return sub;
  }

  getLocalBounds() {
    const sub = this.getSubcurve();
    if (!sub) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }
    return sub.getLocalBounds({ includeStroke: true });
  }

  draw(ctx) {
    const sub = this.getSubcurve();
    if (!sub) return;

    const p = clamp(toFiniteNumber(this.progress, 0), 0, 1);
    const edgeFade = Math.sin(p * Math.PI);
    ctx.save();
    ctx.globalAlpha *= clamp(edgeFade < 0.25 ? edgeFade * 4 : 1, 0, 1);
    if (this.glowBlur > 0) {
      ctx.shadowColor = this.color;
      ctx.shadowBlur = this.glowBlur;
    }
    sub.draw(ctx);
    ctx.restore();
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const cloned = new ShowPassingFlash({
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
      targetPath: this._targetPath ? this._targetPath.copy() : null,
      progress: this.progress,
      flashWidth: this.flashWidth,
      color: this.color && typeof this.color === 'object' ? deepClone(this.color) : this.color,
      strokeWidth: this.strokeWidth,
      byArcLength: this.byArcLength,
      lineCap: this.lineCap,
      lineJoin: this.lineJoin,
    });
    return this._finalizeCopy(cloned, safeOpts);
  }
}

export function showPassingFlash(timeline, targetPath, opts = {}) {
  if (!timeline || typeof timeline.to !== 'function') {
    throw new TypeError('showPassingFlash requires a Timeline instance');
  }

  const flash = opts.node instanceof ShowPassingFlash
    ? opts.node
    : new ShowPassingFlash({ targetPath, ...opts });

  flash.progress = 0;
  timeline.registerTarget(flash);
  timeline.to(
    flash,
    { progress: 1 },
    {
      at: opts.at,
      duration: opts.duration ?? 0.65,
      ease: opts.ease ?? 'power2.inOut',
      sfx: opts.sfx !== undefined ? opts.sfx : 'whoosh',
      advance: opts.advance,
      label: opts.label || 'showPassingFlash',
    },
  );

  return flash;
}

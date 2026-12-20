/**
 * Canonical Integer-Frame Composition, Sequence, Series & RenderGate
 * Implements Interface Contract 1 (Composition / Scene Contract).
 */

import { LAYOUT } from './palette.js';
import { clamp, lerp, resolveEasing } from './easing.js';
import { invertMatrix, mulMatrix, transformPoint } from './node.js';
import { Stage } from './stage.js';
import { Camera } from './camera.js';
import { Timeline } from './timeline.js';

export const TRANSITION_PRESETS = Object.freeze(['fade', 'crossfade', 'wipe', 'slide', 'zoomThrough']);
const TRANSITION_DIRECTIONS = new Set(['left', 'right', 'up', 'down']);

export class RenderGate {
  constructor() {
    this._nextHandle = 1;
    this._pending = new Map();
    this._waiters = [];
    this._error = null;
  }

  get pendingCount() {
    return this._pending.size;
  }

  delayRender(label = 'async-barrier', opts = {}) {
    const handle = this._nextHandle++;
    if (this._error) return handle;
    const timeoutMs = opts.timeoutMs ?? 30000;
    let timer = null;
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => {
        this.cancelRender(new Error(`RenderGate timeout after ${timeoutMs}ms waiting for "${label}"`));
      }, timeoutMs);
    }
    this._pending.set(handle, { label, timer });
    return handle;
  }

  continueRender(handle) {
    const entry = this._pending.get(handle);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    this._pending.delete(handle);
    if (this._pending.size === 0 && !this._error) {
      this._flushWaiters();
    }
  }

  cancelRender(err) {
    const error = err instanceof Error ? err : new Error(String(err ?? 'Render cancelled'));
    if (!this._error) this._error = error;
    for (const entry of this._pending.values()) {
      if (entry.timer) clearTimeout(entry.timer);
    }
    this._pending.clear();
    this._flushWaiters();
  }

  _flushWaiters() {
    const waiters = this._waiters.splice(0, this._waiters.length);
    for (const w of waiters) {
      if (this._error) w.reject(this._error);
      else w.resolve();
    }
  }

  async waitForReady({ checkFonts = true, checkMedia = true, media = [] } = {}) {
    if (this._error) throw this._error;

    if (typeof document !== 'undefined') {
      if (checkFonts && document.fonts && document.fonts.ready) {
        const hFonts = this.delayRender('document.fonts.ready');
        Promise.resolve(document.fonts.ready).then(
          () => this.continueRender(hFonts),
          (err) => this.cancelRender(err)
        );
      }
      if (checkMedia) {
        const docImages = document.images ? Array.from(document.images) : [];
        const allMedia = [...docImages, ...(Array.isArray(media) ? media : [])];
        for (let i = 0; i < allMedia.length; i++) {
          const item = allMedia[i];
          if (!item) continue;
          if (typeof item.decode === 'function' && !item.complete) {
            const hImg = this.delayRender(`media_decode_${i}`);
            Promise.resolve(item.decode()).then(
              () => this.continueRender(hImg),
              (err) => this.cancelRender(err)
            );
          } else if (typeof item.addEventListener === 'function' && item.readyState !== undefined && item.readyState < 2) {
            const hAv = this.delayRender(`media_ready_${i}`);
            const onReady = () => {
              item.removeEventListener('canplaythrough', onReady);
              item.removeEventListener('error', onErr);
              this.continueRender(hAv);
            };
            const onErr = (err) => {
              item.removeEventListener('canplaythrough', onReady);
              item.removeEventListener('error', onErr);
              this.cancelRender(err instanceof Error ? err : new Error(`Media load failed at index ${i}`));
            };
            item.addEventListener('canplaythrough', onReady);
            item.addEventListener('error', onErr);
          }
        }
      }
    }

    if (this._error) throw this._error;
    if (this._pending.size === 0) return;

    await new Promise((resolve, reject) => {
      this._waiters.push({ resolve, reject });
    });
  }
}

export class Sequence {
  constructor({ from = 0, durationInFrames, name = 'sequence', node = null, playbackRate = 1 } = {}) {
    if (!Number.isFinite(from)) {
      throw new RangeError(`Sequence "from" must be finite, got ${from}`);
    }
    if (!Number.isFinite(durationInFrames) || durationInFrames < 1) {
      throw new RangeError(`Sequence "durationInFrames" must be >= 1, got ${durationInFrames}`);
    }
    if (!Number.isFinite(playbackRate) || playbackRate <= 0) {
      throw new RangeError(`Sequence "playbackRate" must be > 0, got ${playbackRate}`);
    }
    this.from = Math.round(from);
    this.durationInFrames = Math.round(durationInFrames);
    this.name = String(name);
    this.node = node;
    this.playbackRate = playbackRate;
  }

  getDurationInParentFrames() {
    return Math.max(1, Math.round(this.durationInFrames / this.playbackRate));
  }

  isActive(frame) {
    return frame >= this.from && frame < this.from + this.getDurationInParentFrames();
  }

  getLocalFrame(frame) {
    if (!this.isActive(frame)) return null;
    return Math.min(
      this.durationInFrames - 1,
      Math.floor((frame - this.from) * this.playbackRate)
    );
  }

  getProgress(frame) {
    return clamp((frame - this.from) / this.getDurationInParentFrames(), 0, 1);
  }

  applyFrame(frame) {
    if (this.node) {
      this.node.visible = this.isActive(frame);
    }
    return this.isActive(frame);
  }
}

export class Series {
  constructor({ startFrame = 0, name = 'series' } = {}) {
    if (!Number.isFinite(startFrame)) {
      throw new RangeError(`Series "startFrame" must be finite, got ${startFrame}`);
    }
    this.startFrame = Math.round(startFrame);
    this.name = String(name);
    this.sequences = [];
  }

  add({ durationInFrames, offset = 0, playbackRate = 1, name, node = null } = {}) {
    if (!Number.isFinite(durationInFrames) || durationInFrames < 1) {
      throw new RangeError(`Series item "durationInFrames" must be >= 1, got ${durationInFrames}`);
    }
    if (!Number.isFinite(playbackRate) || playbackRate <= 0) {
      throw new RangeError(`Series item "playbackRate" must be > 0, got ${playbackRate}`);
    }
    if (!Number.isFinite(offset)) {
      throw new RangeError(`Series item "offset" must be finite, got ${offset}`);
    }

    let from;
    if (this.sequences.length === 0) {
      from = this.startFrame + Math.round(offset);
    } else {
      const prev = this.sequences[this.sequences.length - 1];
      from = prev.from + prev.getDurationInParentFrames() + Math.round(offset);
    }

    const seq = new Sequence({
      from,
      durationInFrames,
      playbackRate,
      name: name ?? `${this.name}_${this.sequences.length}`,
      node,
    });
    this.sequences.push(seq);
    return this;
  }

  getTotalDurationInFrames() {
    if (this.sequences.length === 0) return 0;
    let maxEnd = this.startFrame;
    for (const seq of this.sequences) {
      maxEnd = Math.max(maxEnd, seq.from + seq.getDurationInParentFrames());
    }
    return Math.max(0, maxEnd - this.startFrame);
  }

  getActiveSequence(frame) {
    for (const seq of this.sequences) {
      if (seq.isActive(frame)) return seq;
    }
    return null;
  }

  applyFrame(frame) {
    for (const seq of this.sequences) {
      if (!seq.isActive(frame)) seq.applyFrame(frame);
    }
    for (const seq of this.sequences) {
      if (seq.isActive(frame)) seq.applyFrame(frame);
    }
  }
}

function resolveNodeLocalWipeBounds(node, stageWidth, stageHeight) {
  if (!node) {
    return { x: -stageWidth * 0.5, y: -stageHeight * 0.5, width: stageWidth, height: stageHeight };
  }
  const lb = typeof node.getLocalBounds === 'function' ? node.getLocalBounds() : null;
  if (lb && lb.width > 0 && lb.height > 0) {
    return { x: lb.x, y: lb.y, width: lb.width, height: lb.height };
  }

  const invNodeMat = typeof node.getWorldMatrix === 'function' ? invertMatrix(node.getWorldMatrix()) : null;
  if (invNodeMat && Array.isArray(node.children) && node.children.length > 0) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    const visit = (child) => {
      if (!child || child.visible === false) return;
      const clb = typeof child.getLocalBounds === 'function' ? child.getLocalBounds() : null;
      if (clb && clb.width > 0 && clb.height > 0 && typeof child.getWorldMatrix === 'function') {
        const rel = mulMatrix(invNodeMat, child.getWorldMatrix());
        const cx = clb.x ?? 0;
        const cy = clb.y ?? 0;
        const cw = clb.width ?? 0;
        const ch = clb.height ?? 0;
        const corners = [
          transformPoint(rel, cx, cy),
          transformPoint(rel, cx + cw, cy),
          transformPoint(rel, cx + cw, cy + ch),
          transformPoint(rel, cx, cy + ch),
        ];
        for (const p of corners) {
          if (p.x < minX) minX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.x > maxX) maxX = p.x;
          if (p.y > maxY) maxY = p.y;
        }
      }
      if (Array.isArray(child.children)) {
        for (const grand of child.children) visit(grand);
      }
    };

    for (const child of node.children) visit(child);
    if (Number.isFinite(minX) && maxX > minX && maxY > minY) {
      return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
    }
  }

  return { x: -stageWidth * 0.5, y: -stageHeight * 0.5, width: stageWidth, height: stageHeight };
}

function captureTransitionNodeState(node) {
  return {
    x: node.x,
    y: node.y,
    opacity: node.opacity,
    scaleX: node.scaleX,
    scaleY: node.scaleY,
    clipRect: node.clipRect,
  };
}

export class TransitionSeries extends Series {
  constructor({
    startFrame = 0,
    endFrame = null,
    name = 'transition_series',
    timeline = null,
    width = LAYOUT.width,
    height = LAYOUT.height,
  } = {}) {
    super({ startFrame, name });
    if (endFrame !== null && (typeof endFrame !== 'number' || !Number.isFinite(endFrame))) {
      throw new RangeError(`TransitionSeries "endFrame" must be null or finite, got ${endFrame}`);
    }
    this.endFrame = endFrame !== null ? Math.round(endFrame) : null;
    this.timeline = timeline;
    this.width = Number.isFinite(width) && width > 0 ? width : LAYOUT.width;
    this.height = Number.isFinite(height) && height > 0 ? height : LAYOUT.height;
    this.transitions = [];
    this._lastApplied = new Map();
    this._lastTimelineEvalCount = -1;
  }

  add({ durationInFrames, offset = 0, playbackRate = 1, name, node = null, transition = null } = {}) {
    if (!Number.isFinite(durationInFrames) || durationInFrames < 1) {
      throw new RangeError(`Series item "durationInFrames" must be >= 1, got ${durationInFrames}`);
    }
    if (!Number.isFinite(playbackRate) || playbackRate <= 0) {
      throw new RangeError(`Series item "playbackRate" must be > 0, got ${playbackRate}`);
    }
    if (!Number.isFinite(offset)) {
      throw new RangeError(`Series item "offset" must be finite, got ${offset}`);
    }

    if (transition == null) {
      return super.add({ durationInFrames, offset, playbackRate, name, node });
    }
    if (typeof transition !== 'object') {
      throw new TypeError('TransitionSeries transition must be an object');
    }

    const type = transition.type ?? 'crossfade';
    if (!TRANSITION_PRESETS.includes(type)) {
      throw new RangeError(`Unknown TransitionSeries transition type "${type}"`);
    }

    const durRaw = transition.durationInFrames;
    if (!Number.isFinite(durRaw) || durRaw < 1) {
      throw new RangeError(`Transition "durationInFrames" must be >= 1, got ${durRaw}`);
    }
    const transDur = Math.round(durRaw);

    const direction = transition.direction ?? 'left';
    if (!TRANSITION_DIRECTIONS.has(direction)) {
      throw new RangeError(`Unknown TransitionSeries direction "${direction}"`);
    }

    const easeFn = resolveEasing(transition.ease ?? 'power3.inOut');
    const zoomScale = transition.zoomScale ?? 1.35;
    if (!Number.isFinite(zoomScale) || zoomScale <= 0) {
      throw new RangeError(`Transition "zoomScale" must be > 0, got ${zoomScale}`);
    }

    const nextParentDur = Math.max(1, Math.round(Math.round(durationInFrames) / playbackRate));
    const prev = this.sequences.length > 0 ? this.sequences[this.sequences.length - 1] : null;
    if (prev) {
      const prevParentDur = prev.getDurationInParentFrames();
      const maxTransDur = Math.min(prevParentDur, nextParentDur);
      if (transDur > maxTransDur) {
        throw new RangeError(
          `Transition durationInFrames (${transDur}) exceeds adjacent sequence duration (${maxTransDur})`
        );
      }
    } else if (transDur > nextParentDur) {
      throw new RangeError(
        `Transition durationInFrames (${transDur}) exceeds sequence duration (${nextParentDur})`
      );
    }

    const resolvedOffset = prev ? -transDur : offset;
    super.add({ durationInFrames, offset: resolvedOffset, playbackRate, name, node });

    if (prev) {
      const next = this.sequences[this.sequences.length - 1];
      this.transitions.push({
        prev,
        next,
        type,
        durationInFrames: transDur,
        startFrame: next.from,
        endFrame: next.from + transDur,
        easeFn,
        direction,
        zoomScale,
        sfx: transition.sfx,
      });

      if (this.timeline && typeof this.timeline.sfx === 'function') {
        const sfxCue = transition.sfx !== undefined ? transition.sfx : 'whoosh';
        if (sfxCue) {
          this.timeline.sfx(sfxCue, next.from / this.timeline.fps);
        }
      }
    }

    return this;
  }

  applyFrame(frame) {
    const tlEvalCount = this.timeline?._evalCount ?? -1;
    const timelineRan = this.timeline != null && tlEvalCount !== this._lastTimelineEvalCount;
    if (this.timeline != null) {
      this._lastTimelineEvalCount = tlEvalCount;
    }

    if (!timelineRan) {
      for (const [node, rec] of this._lastApplied.entries()) {
        for (const key of ['x', 'y', 'opacity', 'scaleX', 'scaleY', 'clipRect']) {
          if (node[key] === rec.after[key]) {
            node[key] = rec.base[key];
          }
        }
      }
    }
    this._lastApplied.clear();

    if (this.endFrame !== null && frame >= this.endFrame) {
      for (const seq of this.sequences) {
        if (seq.node) {
          seq.node.visible = true;
        }
      }
      return;
    }

    super.applyFrame(frame);

    const touchedBases = new Map();
    const recordBase = (node) => {
      if (node && !touchedBases.has(node)) {
        touchedBases.set(node, captureTransitionNodeState(node));
      }
    };

    for (const tr of this.transitions) {
      if (frame < tr.startFrame || frame >= tr.endFrame) continue;

      const rawP = clamp((frame - tr.startFrame) / tr.durationInFrames, 0, 1);
      const easedP = tr.easeFn(rawP);
      const prevNode = tr.prev?.node ?? null;
      const nextNode = tr.next?.node ?? null;

      recordBase(prevNode);
      recordBase(nextNode);

      if (tr.type === 'fade' || tr.type === 'crossfade') {
        if (prevNode) prevNode.opacity *= (1 - easedP);
        if (nextNode) nextNode.opacity *= easedP;
      } else if (tr.type === 'slide') {
        const W = this.width;
        const H = this.height;
        if (tr.direction === 'left') {
          if (prevNode) prevNode.x -= W * easedP;
          if (nextNode) nextNode.x += W * (1 - easedP);
        } else if (tr.direction === 'right') {
          if (prevNode) prevNode.x += W * easedP;
          if (nextNode) nextNode.x -= W * (1 - easedP);
        } else if (tr.direction === 'up') {
          if (prevNode) prevNode.y -= H * easedP;
          if (nextNode) nextNode.y += H * (1 - easedP);
        } else {
          if (prevNode) prevNode.y += H * easedP;
          if (nextNode) nextNode.y -= H * (1 - easedP);
        }
      } else if (tr.type === 'wipe') {
        if (nextNode) {
          const b = resolveNodeLocalWipeBounds(nextNode, this.width, this.height);
          if (tr.direction === 'left') {
            nextNode.clipRect = {
              x: b.x + b.width * (1 - easedP),
              y: b.y,
              width: b.width * easedP,
              height: b.height,
            };
          } else if (tr.direction === 'right') {
            nextNode.clipRect = {
              x: b.x,
              y: b.y,
              width: b.width * easedP,
              height: b.height,
            };
          } else if (tr.direction === 'up') {
            nextNode.clipRect = {
              x: b.x,
              y: b.y + b.height * (1 - easedP),
              width: b.width,
              height: b.height * easedP,
            };
          } else {
            nextNode.clipRect = {
              x: b.x,
              y: b.y,
              width: b.width,
              height: b.height * easedP,
            };
          }
        }
      } else if (tr.type === 'zoomThrough') {
        if (prevNode) {
          const sOut = lerp(1, tr.zoomScale, easedP);
          prevNode.scaleX *= sOut;
          prevNode.scaleY *= sOut;
          prevNode.opacity *= (1 - easedP);
        }
        if (nextNode) {
          const sIn = lerp(1 / tr.zoomScale, 1, easedP);
          nextNode.scaleX *= sIn;
          nextNode.scaleY *= sIn;
          nextNode.opacity *= easedP;
        }
      }
    }

    for (const [node, base] of touchedBases.entries()) {
      this._lastApplied.set(node, {
        base,
        after: captureTransitionNodeState(node),
      });
    }
  }
}

function isPlainMetaObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function isSceneClassValue(val) {
  return Boolean(
    typeof val === 'function'
    && val.__fmSceneClass === true
    && typeof val._toSceneDefinition === 'function'
  );
}

function extractNamedSceneMetaOverrides(mod) {
  const meta = {};
  if (!mod || typeof mod !== 'object') return meta;
  if (typeof mod.id === 'string' && mod.id.trim().length > 0) meta.id = mod.id;
  if (mod.width !== undefined) meta.width = mod.width;
  if (mod.height !== undefined) meta.height = mod.height;
  if (mod.fps !== undefined) meta.fps = mod.fps;
  if (mod.durationInFrames !== undefined) meta.durationInFrames = mod.durationInFrames;
  if (mod.defaultProps !== undefined) meta.defaultProps = mod.defaultProps;
  return meta;
}

export function normalizeSceneModule(rawDef) {
  if (isSceneClassValue(rawDef)) {
    return rawDef._toSceneDefinition(rawDef);
  }
  if (!rawDef || typeof rawDef !== 'object' || Array.isArray(rawDef)) {
    return rawDef;
  }
  if (isSceneClassValue(rawDef.default)) {
    const overrides = extractNamedSceneMetaOverrides(rawDef);
    const converted = rawDef.default._toSceneDefinition(rawDef.default, overrides);
    return { ...converted, ...overrides };
  }
  if (rawDef.default && typeof rawDef.default === 'object' && !Array.isArray(rawDef.default)) {
    return { ...rawDef.default, ...rawDef };
  }
  return rawDef;
}

function unwrapSceneModule(rawDef) {
  if (isSceneClassValue(rawDef)) {
    return rawDef._toSceneDefinition(rawDef);
  }
  if (rawDef && typeof rawDef === 'object' && !Array.isArray(rawDef) && isSceneClassValue(rawDef.default)) {
    const overrides = extractNamedSceneMetaOverrides(rawDef);
    const converted = rawDef.default._toSceneDefinition(rawDef.default, overrides);
    return { ...converted, ...overrides };
  }
  if (
    rawDef &&
    typeof rawDef === 'object' &&
    rawDef.default &&
    typeof rawDef.default === 'object' &&
    typeof rawDef.setup !== 'function' &&
    typeof rawDef.calculateMetadata !== 'function' &&
    rawDef.durationInFrames === undefined &&
    typeof rawDef.id !== 'string'
  ) {
    return rawDef.default;
  }
  return rawDef;
}

export async function resolveSceneMetadata(rawDef, opts = {}) {
  if (
    !isSceneClassValue(rawDef)
    && (!rawDef || typeof rawDef !== 'object' || Array.isArray(rawDef))
  ) {
    throw new TypeError('resolveSceneMetadata requires a scene definition object');
  }
  const def = unwrapSceneModule(rawDef);
  if (!def || typeof def !== 'object' || Array.isArray(def)) {
    throw new TypeError('resolveSceneMetadata requires a scene definition object');
  }

  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  if (def.defaultProps !== undefined && def.defaultProps !== null && !isPlainMetaObject(def.defaultProps)) {
    throw new TypeError('Scene "defaultProps" must be a plain object');
  }
  if (safeOpts.props !== undefined && safeOpts.props !== null && !isPlainMetaObject(safeOpts.props)) {
    throw new TypeError('resolveSceneMetadata "props" option must be a plain object');
  }

  const defaultProps = def.defaultProps ? { ...def.defaultProps } : {};
  const mergedProps = { ...defaultProps, ...(safeOpts.props ?? {}) };

  let id = typeof def.id === 'string' && def.id.trim().length > 0 ? def.id.trim() : null;
  let width = def.width ?? LAYOUT.width;
  let height = def.height ?? LAYOUT.height;
  let fps = def.fps ?? LAYOUT.fps;
  let durationInFrames = def.durationInFrames;
  let props = mergedProps;
  let sections = Array.isArray(def.sections) ? def.sections.map((s) => ({ ...s })) : [];

  const hasDynamicMetadata = typeof def.calculateMetadata === 'function';
  if (def.calculateMetadata !== undefined && def.calculateMetadata !== null && !hasDynamicMetadata) {
    throw new TypeError('Scene "calculateMetadata" must be a function');
  }
  if (hasDynamicMetadata) {
    const meta = await def.calculateMetadata({
      defaultProps,
      props: { ...mergedProps },
      width,
      height,
      fps,
      durationInFrames,
      ...(safeOpts.scenePath !== undefined ? { scenePath: safeOpts.scenePath } : {}),
    });

    if (!isPlainMetaObject(meta)) {
      throw new TypeError(
        `calculateMetadata must return a plain object, got ${meta === null ? 'null' : Array.isArray(meta) ? 'Array' : typeof meta}`
      );
    }

    if (meta.id !== undefined) {
      if (typeof meta.id !== 'string' || meta.id.trim().length === 0) {
        throw new TypeError('calculateMetadata return field "id" must be a non-empty string');
      }
      id = meta.id.trim();
    }
    if (meta.width !== undefined) width = meta.width;
    if (meta.height !== undefined) height = meta.height;
    if (meta.fps !== undefined) fps = meta.fps;
    if (meta.durationInFrames !== undefined) durationInFrames = meta.durationInFrames;
    if (meta.sections !== undefined) {
      if (!Array.isArray(meta.sections)) {
        throw new TypeError('calculateMetadata return field "sections" must be an array');
      }
      sections = meta.sections.map((s) => ({ ...s }));
    }
    if (meta.props !== undefined) {
      if (!isPlainMetaObject(meta.props)) {
        throw new TypeError('calculateMetadata return field "props" must be a plain object');
      }
      props = { ...mergedProps, ...meta.props };
    }
  }

  if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0) {
    throw new RangeError(`Scene width must be a positive finite number, got ${width}`);
  }
  if (typeof height !== 'number' || !Number.isFinite(height) || height <= 0) {
    throw new RangeError(`Scene height must be a positive finite number, got ${height}`);
  }
  if (typeof fps !== 'number' || !Number.isFinite(fps) || fps <= 0) {
    throw new RangeError(`Scene fps must be a positive finite number, got ${fps}`);
  }
  if (typeof durationInFrames !== 'number' || !Number.isInteger(durationInFrames) || durationInFrames < 1) {
    throw new RangeError(`Scene durationInFrames must be an integer >= 1, got ${durationInFrames}`);
  }

  if (id === null && typeof safeOpts.fallbackId === 'string' && safeOpts.fallbackId.trim().length > 0) {
    id = safeOpts.fallbackId.trim();
  }

  return {
    id,
    width,
    height,
    fps,
    durationInFrames,
    defaultProps,
    props,
    sections,
    hasDynamicMetadata,
  };
}

export class Composition {
  constructor(rawSceneDef = {}) {
    const sceneDef = normalizeSceneModule(rawSceneDef);
    if (!sceneDef || typeof sceneDef.id !== 'string' || sceneDef.id.trim().length === 0) {
      throw new TypeError('Composition requires a non-empty string "id"');
    }
    const width = sceneDef.width ?? LAYOUT.width;
    const height = sceneDef.height ?? LAYOUT.height;
    const fps = sceneDef.fps ?? LAYOUT.fps;
    const durationInFrames = sceneDef.durationInFrames;

    if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
      throw new RangeError(`Composition dimensions must be positive, got ${width}x${height}`);
    }
    if (!Number.isFinite(fps) || fps <= 0) {
      throw new RangeError(`Composition fps must be > 0, got ${fps}`);
    }
    if (!Number.isInteger(durationInFrames) || durationInFrames < 1) {
      throw new RangeError(`Composition durationInFrames must be an integer >= 1, got ${durationInFrames}`);
    }

    this.id = sceneDef.id;
    this.width = width;
    this.height = height;
    this.fps = fps;
    this.durationInFrames = durationInFrames;
    this.defaultProps = sceneDef.defaultProps ? { ...sceneDef.defaultProps } : {};
    this._resolvedProps = sceneDef._resolvedProps ? { ...sceneDef._resolvedProps } : null;
    this.sections = Array.isArray(sceneDef.sections) ? sceneDef.sections.map((s) => ({ ...s })) : [];
    this.hasDynamicMetadata = Boolean(sceneDef.hasDynamicMetadata);
    this._setup = typeof sceneDef.setup === 'function' ? sceneDef.setup : null;
    this._evaluate = typeof sceneDef.evaluate === 'function' ? sceneDef.evaluate : null;
  }

  static async fromScene(sceneDef, opts = {}) {
    const def = unwrapSceneModule(sceneDef);
    const meta = await resolveSceneMetadata(def, opts);
    let resolvedId = meta.id;
    if (!resolvedId && typeof opts?.scenePath === 'string' && opts.scenePath.trim()) {
      const base = opts.scenePath.trim().split(/[/\\]/).pop() || '';
      const stem = base.replace(/\.[^.]+$/, '');
      if (stem) resolvedId = stem;
    }
    return new Composition({
      ...def,
      id: resolvedId,
      width: meta.width,
      height: meta.height,
      fps: meta.fps,
      durationInFrames: meta.durationInFrames,
      defaultProps: meta.defaultProps,
      _resolvedProps: meta.props,
      sections: meta.sections,
      hasDynamicMetadata: meta.hasDynamicMetadata,
    });
  }

  async setup(inputProps = {}, services = {}) {
    const seed = services.seed ?? 1337;
    const camera = services.camera ?? new Camera({ seed });
    const stage = services.stage ?? new Stage({
      width: this.width,
      height: this.height,
      fps: this.fps,
      seed,
      camera,
      mathLayer: services.mathLayer ?? null,
    });
    stage._composition = this;
    const timeline = services.timeline ?? new Timeline({
      fps: this.fps,
      seed,
      duration: this.durationInFrames / this.fps,
    });
    const renderGate = services.renderGate ?? new RenderGate();

    timeline.registerRoot(stage.root);
    timeline.registerRoot(stage.hud);
    const initialCamera = stage.camera;
    timeline.registerCamera(initialCamera);

    const baseProps = this._resolvedProps ?? this.defaultProps;
    const props = { ...baseProps, ...(inputProps || {}) };
    const sequences = [];
    const seriesList = [];

    const ctx = {
      id: this.id,
      width: this.width,
      height: this.height,
      fps: this.fps,
      durationInFrames: this.durationInFrames,
      stage,
      get camera() {
        return stage.camera;
      },
      set camera(nextCamera) {
        const prevCam = stage.camera;
        stage.setCamera(nextCamera);
        if (prevCam && prevCam !== stage.camera && typeof timeline.unregisterCamera === 'function') {
          timeline.unregisterCamera(prevCam);
        }
        if (typeof timeline.registerCamera === 'function') {
          timeline.registerCamera(stage.camera);
        }
      },
      timeline,
      audio: services.audio ?? null,
      assets: services.assets ?? null,
      props,
      renderGate,
      delayRender: (label, opts) => renderGate.delayRender(label, opts),
      continueRender: (handle) => renderGate.continueRender(handle),
      cancelRender: (err) => renderGate.cancelRender(err),
      sequences,
      series: seriesList,
      addSequence: (seqOpts) => {
        const seq = seqOpts instanceof Sequence ? seqOpts : new Sequence(seqOpts);
        sequences.push(seq);
        return seq;
      },
      createSeries: (seriesOpts) => {
        const ser = new Series(seriesOpts);
        seriesList.push(ser);
        return ser;
      },
      createTransitionSeries: (seriesOpts = {}) => {
        const ser = new TransitionSeries({
          timeline,
          width: this.width,
          height: this.height,
          ...seriesOpts,
        });
        seriesList.push(ser);
        return ser;
      },
    };

    if (ctx.assets && typeof ctx.assets.registerWithRenderGate === 'function') {
      ctx.assets.registerWithRenderGate(renderGate);
      if (!ctx.assets.manifest && typeof ctx.assets.whenReady === 'function') {
        await ctx.assets.whenReady().catch(() => {});
      }
    }

    const setupFn = this._setup ?? (typeof services.setup === 'function' ? services.setup : null);
    if (setupFn && !renderGate._error && !ctx.assets?._loadError) {
      const setupResult = await setupFn(ctx);
      if (setupResult !== undefined) {
        ctx.setupResult = setupResult;
      }
    }

    if (stage.camera !== initialCamera) {
      if (typeof timeline.unregisterCamera === 'function') {
        timeline.unregisterCamera(initialCamera);
      }
      if (typeof timeline.registerCamera === 'function') {
        timeline.registerCamera(stage.camera);
      }
    }

    if (ctx.assets && ctx.assets !== services.assets && typeof ctx.assets.registerWithRenderGate === 'function') {
      ctx.assets.registerWithRenderGate(renderGate);
    }

    await renderGate.waitForReady(services.readyOptions);
    if (typeof stage?.relayout === 'function') {
      stage.relayout();
    }
    timeline.bake();
    return ctx;
  }

  evaluate(frame, ctx) {
    if (!Number.isInteger(frame)) {
      throw new TypeError(`Composition.evaluate requires an integer frame, got ${frame}`);
    }
    if (ctx) {
      ctx.timeline.evaluateFrame(frame);
      if (Array.isArray(ctx.sequences)) {
        for (const seq of ctx.sequences) seq.applyFrame(frame);
      }
      if (Array.isArray(ctx.series)) {
        for (const ser of ctx.series) ser.applyFrame(frame);
      }
    }
    if (this._evaluate) {
      this._evaluate(frame, ctx);
    }
  }

  evaluateFrame(frame, ctx) {
    return this.evaluate(frame, ctx);
  }
}

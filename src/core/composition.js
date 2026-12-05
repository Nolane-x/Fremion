/**
 * Canonical Integer-Frame Composition, Sequence, Series & RenderGate
 * Implements Interface Contract 1 (Composition / Scene Contract).
 */

import { LAYOUT } from './palette.js';
import { clamp } from './easing.js';
import { Stage } from './stage.js';
import { Camera } from './camera.js';
import { Timeline } from './timeline.js';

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

export class Composition {
  constructor(sceneDef = {}) {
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
    this._setup = typeof sceneDef.setup === 'function' ? sceneDef.setup : null;
    this._evaluate = typeof sceneDef.evaluate === 'function' ? sceneDef.evaluate : null;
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
    const timeline = services.timeline ?? new Timeline({
      fps: this.fps,
      seed,
      duration: this.durationInFrames / this.fps,
    });
    const renderGate = services.renderGate ?? new RenderGate();

    timeline.registerRoot(stage.root);
    timeline.registerRoot(stage.hud);
    timeline.registerCamera(stage.camera);

    const props = { ...this.defaultProps, ...(inputProps || {}) };
    const sequences = [];
    const seriesList = [];

    const ctx = {
      id: this.id,
      width: this.width,
      height: this.height,
      fps: this.fps,
      durationInFrames: this.durationInFrames,
      stage,
      camera: stage.camera,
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
    };

    const setupFn = this._setup ?? (typeof services.setup === 'function' ? services.setup : null);
    if (setupFn) {
      await setupFn(ctx);
    }

    timeline.bake();
    await renderGate.waitForReady(services.readyOptions);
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

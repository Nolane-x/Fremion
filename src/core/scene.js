/**
 * First-Class Manim `Scene` Class Lifecycle, Sections & `defineScene`
 * (Wave 9 Milestone 2 / ADR-038)
 *
 * 100% browser-safe ESM, deterministic integer-frame evaluation, zero circular core imports.
 */

import { LAYOUT } from './palette.js';
import { Node } from './node.js';
import { Stage } from './stage.js';
import { Camera } from './camera.js';
import { Timeline } from './timeline.js';
import { resolveEasing } from './easing.js';
import {
  AnimateBuilder,
  Animation,
  AnimationGroup,
  ChangeSpeed,
  Wait,
  isAnimation,
} from './animation.js';

const TIME_EPS = 1e-9;

function normZero(v) {
  return Math.abs(v) < 1e-12 ? 0 : v;
}

function assertPlainOptions(opts, label) {
  if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
    throw new TypeError(`${label} options must be a plain object, got ${Array.isArray(opts) ? 'array' : typeof opts}`);
  }
  return opts && typeof opts === 'object' ? opts : {};
}

function hasAnyOpForTarget(timeline, target) {
  if (!timeline) return false;
  for (const tw of timeline.tweens || []) {
    if (tw.target === target) return true;
  }
  for (const ac of timeline.actions || []) {
    if (ac.target === target) return true;
    if (Array.isArray(ac.meta?.targets) && ac.meta.targets.includes(target)) return true;
  }
  return false;
}

function flattenMobjectArgs(args, methodName) {
  const out = [];
  for (const arg of args) {
    if (arg === null || arg === undefined) continue;
    if (Array.isArray(arg)) {
      for (const item of arg) {
        if (item === null || item === undefined) continue;
        if (!(item instanceof Node)) {
          throw new TypeError(`Scene.${methodName} expects Node instances, got ${typeof item}`);
        }
        out.push(item);
      }
    } else if (arg instanceof Node) {
      out.push(arg);
    } else {
      throw new TypeError(`Scene.${methodName} expects Node instances, got ${typeof arg}`);
    }
  }
  return out;
}

function framesFromTimeSec(timeSec, fps) {
  const raw = timeSec * fps;
  const rounded = Math.round(raw);
  if (Math.abs(raw - rounded) < 1e-6) {
    return Math.max(0, rounded);
  }
  return Math.max(0, Math.ceil(raw - 1e-9));
}

/**
 * Resolve a section from a `sections` array by exact NFC name string or 0-based integer index.
 * Throws a descriptive RangeError when not found.
 */
export function resolveSceneSection(sections, nameOrIndex) {
  if (!Array.isArray(sections) || sections.length === 0) {
    throw new RangeError('Scene defines no sections');
  }

  if (typeof nameOrIndex === 'number') {
    if (!Number.isInteger(nameOrIndex) || nameOrIndex < 0 || nameOrIndex >= sections.length) {
      throw new RangeError(
        `Section index ${nameOrIndex} is out of bounds [0, ${sections.length - 1}]`,
      );
    }
    return { ...sections[nameOrIndex] };
  }

  if (typeof nameOrIndex === 'string') {
    const trimmed = nameOrIndex.normalize('NFC').trim();
    if (!trimmed) {
      throw new RangeError('Section selector must be a non-empty name or 0-based integer index');
    }
    const byName = sections.find((s) => String(s?.name ?? '').normalize('NFC') === trimmed);
    if (byName) {
      return { ...byName };
    }
    if (/^\d+$/.test(trimmed)) {
      const idx = Number(trimmed);
      if (Number.isSafeInteger(idx) && idx >= 0 && idx < sections.length) {
        return { ...sections[idx] };
      }
    }
    const available = sections.map((s) => `${s.index}:"${s.name}"`).join(', ');
    throw new RangeError(`Unknown section "${trimmed}". Available sections: ${available}`);
  }

  throw new TypeError(
    `Section selector must be a string name or 0-based integer index, got ${nameOrIndex === null ? 'null' : typeof nameOrIndex}`,
  );
}

/**
 * Type guard checking whether `val` is the `Scene` base class or a subclass of `Scene`.
 */
export function isSceneClass(val) {
  if (typeof val !== 'function') return false;
  return val === Scene || val.prototype instanceof Scene || val.__fmSceneClass === true;
}

export class Scene {
  static __fmSceneClass = true;

  static _toSceneDefinition(SceneClass, meta = {}) {
    return defineScene(SceneClass, meta);
  }

  constructor(ctx = {}) {
    const safeCtx = assertPlainOptions(ctx, 'Scene');
    const width = safeCtx.width ?? safeCtx.stage?.width ?? LAYOUT.width;
    const height = safeCtx.height ?? safeCtx.stage?.height ?? LAYOUT.height;
    const fps = safeCtx.fps ?? safeCtx.timeline?.fps ?? safeCtx.stage?.fps ?? LAYOUT.fps;
    const seed = safeCtx.seed ?? safeCtx.timeline?.seed ?? safeCtx.stage?.seed ?? 1337;

    if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0) {
      throw new RangeError(`Scene width must be a finite positive number, got ${width}`);
    }
    if (typeof height !== 'number' || !Number.isFinite(height) || height <= 0) {
      throw new RangeError(`Scene height must be a finite positive number, got ${height}`);
    }
    if (typeof fps !== 'number' || !Number.isFinite(fps) || fps <= 0) {
      throw new RangeError(`Scene fps must be a finite positive number, got ${fps}`);
    }

    const camera = safeCtx.camera ?? safeCtx.stage?.camera ?? new Camera({ seed });
    const stage = safeCtx.stage ?? new Stage({
      width,
      height,
      fps,
      seed,
      camera,
      mathLayer: safeCtx.mathLayer ?? null,
    });
    const timeline = safeCtx.timeline ?? new Timeline({
      fps,
      seed,
      width,
      height,
    });

    if (!safeCtx.timeline) {
      timeline.registerRoot(stage.root);
      timeline.registerRoot(stage.hud);
    }
    if (typeof timeline.registerCamera === 'function') {
      timeline.registerCamera(stage.camera);
    }

    this.stage = stage;
    this.timeline = timeline;
    this.audio = safeCtx.audio ?? null;
    this.camera = stage.camera;
    this.props = safeCtx.props && typeof safeCtx.props === 'object' ? { ...safeCtx.props } : {};
    this.renderGate = safeCtx.renderGate ?? null;
    this.fps = fps;
    this.width = width;
    this.height = height;
    this.time = 0;
    this.mobjects = [];
    this.sections = [];
    this.skippedSections = [];
    this.subcaptions = [];

    this._openSection = null;
    this._lastEmptySection = null;
    this._usedSectionNames = new Set();
    this._removedNodeOpacities = new Map();
    this._finalized = false;
    this._maxZCursor = null;
    this._minZCursor = null;
  }

  /** Overridable setup hook (called before construct()). */
  setup() {}

  /** Overridable main scene authoring hook (sync or async). */
  construct() {}

  /** Overridable teardown hook (called after construct()). */
  teardown() {}

  setCamera(camera) {
    const prevCam = this.camera;
    this.stage.setCamera(camera);
    this.camera = this.stage.camera;
    if (this.timeline) {
      if (prevCam && prevCam !== this.camera) {
        if (typeof this.timeline.unregisterCamera === 'function') {
          this.timeline.unregisterCamera(prevCam);
        } else if (this.timeline._cameras instanceof Set) {
          this.timeline._cameras.delete(prevCam);
        }
      }
      if (typeof this.timeline.registerCamera === 'function') {
        this.timeline.registerCamera(this.camera);
      }
    }
    return this;
  }

  add(...mobjects) {
    const nodes = flattenMobjectArgs(mobjects, 'add');
    for (const node of nodes) {
      const hadParent = Boolean(node.parent);
      if (!hadParent) {
        this.stage.add(node);
      }
      this.timeline.registerTarget(node);

      if (!this.mobjects.includes(node)) {
        this.mobjects.push(node);
      }

      if (this.time > TIME_EPS) {
        if (!hadParent && !hasAnyOpForTarget(this.timeline, node)) {
          node.visible = false;
        }
        const setProps = { visible: true };
        if (this._removedNodeOpacities.has(node)) {
          setProps.opacity = this._removedNodeOpacities.get(node);
          this._removedNodeOpacities.delete(node);
        }
        this.timeline.set(node, setProps, { at: this.time });
      }
    }
    return this;
  }

  remove(...mobjects) {
    const nodes = flattenMobjectArgs(mobjects, 'remove');
    for (const node of nodes) {
      const idx = this.mobjects.indexOf(node);
      if (idx !== -1) {
        this.mobjects.splice(idx, 1);
      }

      if (this.time <= TIME_EPS && !hasAnyOpForTarget(this.timeline, node)) {
        if (node.parent && typeof node.parent.remove === 'function') {
          node.parent.remove(node);
        }
      } else {
        this.timeline.registerTarget(node);
        this.timeline.set(node, { visible: false }, { at: this.time });
      }
    }
    return this;
  }

  clear() {
    if (this.mobjects.length === 0) return this;
    return this.remove(...[...this.mobjects]);
  }

  bringToFront(...mobjects) {
    const nodes = flattenMobjectArgs(mobjects, 'bringToFront');
    let maxZ = this._maxZCursor !== null ? this._maxZCursor : 0;
    for (const ch of this.stage.root.children) {
      const z = Number.isFinite(ch?.zIndex) ? ch.zIndex : 0;
      if (z > maxZ) maxZ = z;
    }
    for (const ch of this.mobjects) {
      const z = Number.isFinite(ch?.zIndex) ? ch.zIndex : 0;
      if (z > maxZ) maxZ = z;
    }
    for (const node of nodes) {
      if (Array.isArray(node.parent?.children)) {
        for (const ch of node.parent.children) {
          const z = Number.isFinite(ch?.zIndex) ? ch.zIndex : 0;
          if (z > maxZ) maxZ = z;
        }
      }
    }
    for (const node of nodes) {
      maxZ += 1;
      if (this.time <= TIME_EPS) {
        node.setZIndex(maxZ);
        if (node.parent && typeof node.parent.add === 'function') {
          node.parent.add(node);
        }
      } else {
        this.timeline.registerTarget(node);
        this.timeline.set(node, { zIndex: maxZ }, { at: this.time });
      }
    }
    this._maxZCursor = maxZ;
    return this;
  }

  bringToBack(...mobjects) {
    const nodes = flattenMobjectArgs(mobjects, 'bringToBack');
    let minZ = this._minZCursor !== null ? this._minZCursor : 0;
    for (const ch of this.stage.root.children) {
      const z = Number.isFinite(ch?.zIndex) ? ch.zIndex : 0;
      if (z < minZ) minZ = z;
    }
    for (const ch of this.mobjects) {
      const z = Number.isFinite(ch?.zIndex) ? ch.zIndex : 0;
      if (z < minZ) minZ = z;
    }
    for (const node of nodes) {
      if (Array.isArray(node.parent?.children)) {
        for (const ch of node.parent.children) {
          const z = Number.isFinite(ch?.zIndex) ? ch.zIndex : 0;
          if (z < minZ) minZ = z;
        }
      }
    }
    for (const node of nodes) {
      minZ -= 1;
      if (this.time <= TIME_EPS) {
        node.setZIndex(minZ);
        if (node.parent && typeof node.parent.addToBack === 'function') {
          node.parent.addToBack(node);
        }
      } else {
        this.timeline.registerTarget(node);
        this.timeline.set(node, { zIndex: minZ }, { at: this.time });
      }
    }
    this._minZCursor = minZ;
    return this;
  }

  addSound(presetOrSpec, opts = {}) {
    if (
      presetOrSpec === null
      || presetOrSpec === undefined
      || (typeof presetOrSpec !== 'string' && (typeof presetOrSpec !== 'object' || Array.isArray(presetOrSpec)))
    ) {
      throw new TypeError('Scene.addSound requires a non-empty preset string or SFX specification object');
    }
    if (typeof presetOrSpec === 'string' && presetOrSpec.trim().length === 0) {
      throw new TypeError('Scene.addSound preset string must be non-empty');
    }
    const safeOpts = assertPlainOptions(opts, 'Scene.addSound');
    const offset = safeOpts.offset ?? 0;
    if (typeof offset !== 'number' || !Number.isFinite(offset)) {
      throw new RangeError(`Scene.addSound offset must be finite, got ${offset}`);
    }
    const at = safeOpts.at !== undefined ? safeOpts.at : Math.max(0, this.time + offset);
    if (typeof at !== 'number' || !Number.isFinite(at) || at < 0) {
      throw new RangeError(`Scene.addSound time must be a finite number >= 0, got ${at}`);
    }

    const cue = typeof presetOrSpec === 'string'
      ? { ...safeOpts, preset: presetOrSpec.trim(), time: at }
      : { ...safeOpts, ...presetOrSpec, time: at };

    if (this.audio && typeof this.audio.addSfx === 'function') {
      this.audio.addSfx(cue, at);
    } else if (this.timeline && typeof this.timeline.sfx === 'function') {
      this.timeline.sfx(cue, at);
    }
    return this;
  }

  play(...args) {
    if (args.length === 0) {
      throw new RangeError('Scene.play requires at least one Animation');
    }

    let playOpts = {};
    let rawItems = args;
    const last = args[args.length - 1];
    if (
      last !== null
      && typeof last === 'object'
      && !Array.isArray(last)
      && !isAnimation(last)
      && !(last instanceof Node)
    ) {
      playOpts = last;
      rawItems = args.slice(0, -1);
    }

    const animations = [];
    for (const item of rawItems) {
      if (Array.isArray(item)) {
        for (const sub of item) {
          if (sub !== null && sub !== undefined) animations.push(sub);
        }
      } else if (item !== null && item !== undefined) {
        animations.push(item);
      }
    }

    if (animations.length === 0) {
      throw new RangeError('Scene.play requires at least one Animation');
    }
    for (let i = 0; i < animations.length; i++) {
      if (!isAnimation(animations[i])) {
        throw new TypeError(`Scene.play argument [${i}] must be an Animation or node.animate builder`);
      }
    }

    const hasRunTime = playOpts.runTime !== undefined || playOpts.duration !== undefined;
    const runTimeOverride = playOpts.runTime !== undefined ? playOpts.runTime : playOpts.duration;
    if (hasRunTime && (typeof runTimeOverride !== 'number' || !Number.isFinite(runTimeOverride) || runTimeOverride <= 0)) {
      throw new RangeError(`Scene.play runTime must be a finite number > 0, got ${runTimeOverride}`);
    }
    const hasRateFunc = playOpts.rateFunc !== undefined || playOpts.ease !== undefined;
    const rawRateFunc = playOpts.rateFunc !== undefined ? playOpts.rateFunc : playOpts.ease;
    const resolvedRateFunc = hasRateFunc ? resolveEasing(rawRateFunc) : null;
    const hasLagRatio = playOpts.lagRatio !== undefined;
    if (hasLagRatio && (typeof playOpts.lagRatio !== 'number' || !Number.isFinite(playOpts.lagRatio) || playOpts.lagRatio < 0)) {
      throw new RangeError(`Scene.play lagRatio must be a finite number >= 0, got ${playOpts.lagRatio}`);
    }
    const hasSuspend = playOpts.suspendMobjectUpdating !== undefined;
    if (hasSuspend && typeof playOpts.suspendMobjectUpdating !== 'boolean') {
      throw new TypeError(`Scene.play suspendMobjectUpdating must be a boolean, got ${typeof playOpts.suspendMobjectUpdating}`);
    }
    const hasAudio = playOpts.audio !== undefined || playOpts.sfx !== undefined;
    const rawAudio = playOpts.audio !== undefined ? playOpts.audio : playOpts.sfx;
    if (
      hasAudio
      && rawAudio !== null
      && rawAudio !== false
      && typeof rawAudio !== 'string'
      && (typeof rawAudio !== 'object' || Array.isArray(rawAudio))
    ) {
      throw new TypeError(`Scene.play audio/sfx must be a preset string, SFX object, null, or false, got ${typeof rawAudio}`);
    }
    if (typeof rawAudio === 'string' && rawAudio.trim().length === 0) {
      throw new TypeError('Scene.play audio/sfx preset string must be non-empty');
    }
    const hasRemover = playOpts.remover !== undefined;
    if (hasRemover && typeof playOpts.remover !== 'boolean') {
      throw new TypeError(`Scene.play remover must be a boolean, got ${typeof playOpts.remover}`);
    }
    const hasIntroducer = playOpts.introducer !== undefined;
    if (hasIntroducer && typeof playOpts.introducer !== 'boolean') {
      throw new TypeError(`Scene.play introducer must be a boolean, got ${typeof playOpts.introducer}`);
    }

    const applySinglePlayOpts = (targetAnim) => {
      if (targetAnim instanceof AnimationGroup && hasLagRatio) {
        const rebuiltOpts = { lagRatio: normZero(playOpts.lagRatio) };
        if (hasRunTime) rebuiltOpts.runTime = normZero(runTimeOverride);
        else if (targetAnim._hasExplicitRunTime) rebuiltOpts.runTime = targetAnim.runTime;
        if (hasRateFunc) rebuiltOpts.rateFunc = resolvedRateFunc;
        else if (targetAnim._hasCustomGroupRateFunc) rebuiltOpts.rateFunc = targetAnim.rateFunc;
        if (hasAudio) rebuiltOpts.audio = rawAudio || null;
        else if (targetAnim.audio) rebuiltOpts.audio = targetAnim.audio;
        if (targetAnim.group) rebuiltOpts.group = targetAnim.group;
        if (hasSuspend) rebuiltOpts.suspendMobjectUpdating = playOpts.suspendMobjectUpdating;
        else if (targetAnim._explicitSuspend) rebuiltOpts.suspendMobjectUpdating = targetAnim.suspendMobjectUpdating;
        if (hasRemover) rebuiltOpts.remover = playOpts.remover;
        else if (targetAnim.remover) rebuiltOpts.remover = targetAnim.remover;
        if (hasIntroducer) rebuiltOpts.introducer = playOpts.introducer;
        else if (targetAnim.introducer) rebuiltOpts.introducer = targetAnim.introducer;
        return new AnimationGroup(targetAnim.animations, rebuiltOpts);
      }
      if ((targetAnim instanceof AnimationGroup || targetAnim instanceof ChangeSpeed) && (hasRunTime || hasRateFunc)) {
        const groupOpts = { lagRatio: 0 };
        if (hasRunTime) groupOpts.runTime = normZero(runTimeOverride);
        if (hasRateFunc) groupOpts.rateFunc = resolvedRateFunc;
        if (hasSuspend) groupOpts.suspendMobjectUpdating = playOpts.suspendMobjectUpdating;
        if (hasAudio) groupOpts.audio = rawAudio || null;
        if (hasRemover) groupOpts.remover = playOpts.remover;
        if (hasIntroducer) groupOpts.introducer = playOpts.introducer;
        return new AnimationGroup([targetAnim], groupOpts);
      }
      if (targetAnim instanceof AnimationGroup || targetAnim instanceof ChangeSpeed) {
        if (hasSuspend) {
          targetAnim.suspendMobjectUpdating = playOpts.suspendMobjectUpdating;
          targetAnim._explicitSuspend = true;
        }
        if (hasAudio) targetAnim.audio = rawAudio || null;
        if (hasRemover) {
          targetAnim.remover = playOpts.remover;
          targetAnim._explicitRemover = true;
        }
        if (hasIntroducer) {
          targetAnim.introducer = playOpts.introducer;
          targetAnim._explicitIntroducer = true;
        }
        return targetAnim;
      }
      if (hasRunTime) targetAnim.runTime = normZero(runTimeOverride);
      if (hasRateFunc) targetAnim.rateFunc = resolvedRateFunc;
      if (hasLagRatio) targetAnim.lagRatio = normZero(playOpts.lagRatio);
      if (hasSuspend) targetAnim.suspendMobjectUpdating = playOpts.suspendMobjectUpdating;
      if (hasAudio) targetAnim.audio = rawAudio || null;
      if (hasRemover) targetAnim.remover = playOpts.remover;
      if (hasIntroducer) targetAnim.introducer = playOpts.introducer;
      return targetAnim;
    };

    let runnable;
    if (animations.length === 1) {
      const single = animations[0];
      if (single instanceof AnimateBuilder) {
        const hasAnyOverride = hasRunTime || hasRateFunc || hasLagRatio || hasSuspend || hasAudio || hasRemover || hasIntroducer;
        if (hasAnyOverride) {
          const overrideOpts = {};
          if (hasRunTime) overrideOpts.runTime = normZero(runTimeOverride);
          if (hasRateFunc) overrideOpts.rateFunc = resolvedRateFunc;
          if (hasLagRatio) overrideOpts.lagRatio = normZero(playOpts.lagRatio);
          if (hasSuspend) overrideOpts.suspendMobjectUpdating = playOpts.suspendMobjectUpdating;
          if (hasAudio) overrideOpts.audio = rawAudio || null;
          if (hasRemover) overrideOpts.remover = playOpts.remover;
          if (hasIntroducer) overrideOpts.introducer = playOpts.introducer;
          const built = single.build(overrideOpts);
          runnable = built instanceof AnimateBuilder ? built : applySinglePlayOpts(built);
        } else {
          runnable = single;
        }
      } else {
        runnable = applySinglePlayOpts(single);
      }
    } else {
      const groupOpts = { lagRatio: hasLagRatio ? playOpts.lagRatio : 0 };
      if (hasRunTime) groupOpts.runTime = runTimeOverride;
      if (hasRateFunc) groupOpts.rateFunc = resolvedRateFunc;
      if (hasSuspend) groupOpts.suspendMobjectUpdating = playOpts.suspendMobjectUpdating;
      if (hasAudio) groupOpts.audio = rawAudio || null;
      if (hasRemover) groupOpts.remover = playOpts.remover;
      if (hasIntroducer) groupOpts.introducer = playOpts.introducer;
      runnable = new AnimationGroup(animations, groupOpts);
    }

    const startTime = this.time;
    const scheduleCtx = {
      stage: this.stage,
      scene: this,
      audio: this.audio,
      camera: this.camera,
      fps: this.fps,
      advance: false,
    };

    let scheduled;
    if (this._openSection?.skipAnimations === true) {
      // Manim skip_animations=True semantics: instant 0-duration end-state transition without advancing wall-clock time
      runnable.begin(scheduleCtx);
      const targets = runnable.getAllMobjects().filter((m) => m instanceof Node);
      for (const t of targets) {
        this.timeline.registerTarget(t);
      }
      runnable._prepareScheduleOnTimeline(this.timeline, startTime, scheduleCtx);
      const actionOpts = {
        at: startTime,
        duration: 0,
        ease: 'linear',
        persist: true,
        advance: false,
        label: `skip_${runnable.name}_${runnable.mobject?.id ?? 'anim'}`,
      };
      if (targets.length === 1) {
        actionOpts.target = targets[0];
      } else if (targets.length > 1) {
        actionOpts.target = targets[0];
        actionOpts.meta = { targets };
      }
      const evalCtx = { ...scheduleCtx, _inTimelineEval: true, _groupStartTime: startTime };
      this.timeline.action(() => {
        runnable.finish(evalCtx);
      }, actionOpts);
      scheduled = { startTime, endTime: startTime, duration: 0 };
    } else {
      scheduled = runnable.schedule(this.timeline, startTime, scheduleCtx);
    }

    // Mount any still-unmounted target mobjects onto this.stage AFTER parent-aware scheduling
    const allMobs = runnable.getAllMobjects();
    for (const mob of allMobs) {
      if (mob instanceof Node) {
        if (!mob.parent) {
          this.stage.add(mob);
        }
        if (!this.mobjects.includes(mob)) {
          this.mobjects.push(mob);
        }
      }
    }

    if (typeof playOpts.subcaption === 'string' && playOpts.subcaption.trim().length > 0) {
      const subOffset = playOpts.subcaptionOffset ?? 0;
      const subDur = playOpts.subcaptionDuration ?? scheduled.duration;
      this.subcaptions.push({
        text: playOpts.subcaption.normalize('NFC'),
        startTime: Math.max(0, startTime + subOffset),
        endTime: Math.max(0, startTime + subOffset + Math.max(0, subDur)),
      });
    }

    this.time = normZero(startTime + scheduled.duration);
    this.timeline.cursor = Math.max(this.timeline.cursor, this.time);

    // Track chronological remover / introducer lifecycle transitions cleanly (handles Succession(FadeOut, FadeIn))
    const removeMobjectFromScene = (mob, anim) => {
      if (!(mob instanceof Node)) return;
      const idx = this.mobjects.indexOf(mob);
      if (idx !== -1) this.mobjects.splice(idx, 1);
      const startSnap = anim._allMobjectSnapshots?.get(mob)?.get(mob)
        ?? (mob === anim.mobject ? anim._startSnapshot : null);
      const preOp = mob._fmPreIntroProps?.opacity
        ?? (startSnap?.opacity > 0.001 ? startSnap.opacity : null)
        ?? (mob.opacity > 0.001 ? mob.opacity : 1);
      this._removedNodeOpacities.set(mob, preOp > 0.001 ? preOp : 1);
    };
    const addMobjectToScene = (mob) => {
      if (!(mob instanceof Node)) return;
      if (!this.mobjects.includes(mob)) {
        this.mobjects.push(mob);
      }
      this._removedNodeOpacities.delete(mob);
    };
    const applyLifecycleEvents = (anim, offset = 0) => {
      if (anim instanceof AnimationGroup) {
        const ordered = anim._scheduleItems
          .map((item, idx) => ({ item, idx, end: offset + item.end }))
          .sort((a, b) => (a.end - b.end) || (a.idx - b.idx));
        for (const { item } of ordered) {
          applyLifecycleEvents(item.anim, offset + item.start);
        }
        if (anim.introducer) {
          for (const mob of anim.getAllMobjects()) addMobjectToScene(mob);
        }
        if (anim.remover) {
          for (const mob of anim.getAllMobjects()) removeMobjectFromScene(mob, anim);
        }
        return;
      }
      if (anim instanceof ChangeSpeed) {
        applyLifecycleEvents(anim.animation, offset);
        if (anim._explicitIntroducer && anim.introducer) {
          for (const mob of anim.getAllMobjects()) addMobjectToScene(mob);
        }
        if (anim._explicitRemover && anim.remover) {
          for (const mob of anim.getAllMobjects()) removeMobjectFromScene(mob, anim);
        }
        return;
      }
      if (anim instanceof AnimateBuilder && anim._resolvedOverride) {
        applyLifecycleEvents(anim._resolvedOverride, offset);
        return;
      }
      if (anim.remover && anim.mobject instanceof Node) {
        removeMobjectFromScene(anim.mobject, anim);
      }
      if (anim.introducer) {
        for (const mob of anim.getAllMobjects()) {
          addMobjectToScene(mob);
        }
      }
      if (anim.target instanceof Node && (anim.remover || anim._hasTargetExpr)) {
        addMobjectToScene(anim.target);
      }
    };
    applyLifecycleEvents(runnable, startTime);

    return this;
  }

  wait(duration = 1.0, opts = {}) {
    if (typeof duration !== 'number' || !Number.isFinite(duration) || duration < 0) {
      throw new RangeError(`Scene.wait duration must be a finite number >= 0, got ${duration}`);
    }
    const safeOpts = assertPlainOptions(opts, 'Scene.wait');
    if (this._openSection?.skipAnimations === true) {
      new Wait(duration, safeOpts);
      return this;
    }
    const waitAnim = new Wait(duration, safeOpts);
    const scheduled = waitAnim.schedule(this.timeline, this.time, {
      stage: this.stage,
      scene: this,
      audio: this.audio,
      camera: this.camera,
      fps: this.fps,
      advance: false,
    });
    this.time = normZero(this.time + scheduled.duration);
    this.timeline.cursor = Math.max(this.timeline.cursor, this.time);
    return this;
  }

  nextSection(name = '', opts = {}) {
    if (name !== undefined && name !== null && typeof name !== 'string') {
      throw new TypeError(`Scene.nextSection name must be a string, got ${typeof name}`);
    }
    const safeOpts = assertPlainOptions(opts, 'Scene.nextSection');
    const type = typeof safeOpts.type === 'string' && safeOpts.type.trim().length > 0
      ? safeOpts.type.normalize('NFC').trim()
      : 'default';
    const skipAnimations = Boolean(safeOpts.skipAnimations ?? false);

    // If previous animations ran before the first explicit nextSection(), close implicit section 0
    if (this._openSection === null && this.sections.length === 0 && this.time > TIME_EPS) {
      const endFrame = Math.max(0, framesFromTimeSec(this.time, this.fps) - 1);
      const implicitName = 'section_0';
      this._usedSectionNames.add(implicitName);
      this.sections.push({
        index: 0,
        name: implicitName,
        type: 'default',
        startTime: 0,
        endTime: this.time,
        startFrame: 0,
        endFrame,
        skipAnimations: false,
      });
    }

    // Close currently open section; omit 0-duration empty sections from renderable ranges to prevent frame overlap
    if (this._openSection !== null) {
      const endTime = this.time;
      const startTime = this._openSection.startTime;
      if (endTime - startTime <= TIME_EPS) {
        const emptySec = {
          ...this._openSection,
          endTime,
          endFrame: this._openSection.startFrame,
        };
        this.skippedSections.push(emptySec);
        this._lastEmptySection = emptySec;
      } else {
        const startFrame = this._openSection.startFrame;
        const rawEndFrame = framesFromTimeSec(endTime, this.fps) - 1;
        const endFrame = Math.max(startFrame, rawEndFrame);
        this.sections.push({
          ...this._openSection,
          index: this.sections.length,
          endTime,
          endFrame,
        });
      }
      this._openSection = null;
    }

    const nextIdx = this.sections.length;
    const rawTrimmed = typeof name === 'string' ? name.normalize('NFC').trim() : '';
    let resolvedName;
    if (rawTrimmed.length > 0) {
      resolvedName = rawTrimmed;
      if (this._usedSectionNames.has(resolvedName)) {
        throw new RangeError(`Duplicate section name "${resolvedName}"`);
      }
    } else {
      let suffix = nextIdx;
      resolvedName = `section_${suffix}`;
      while (this._usedSectionNames.has(resolvedName)) {
        suffix += 1;
        resolvedName = `section_${suffix}`;
      }
    }
    this._usedSectionNames.add(resolvedName);

    const startTime = this.time;
    const startFrame = framesFromTimeSec(startTime, this.fps);
    this._openSection = {
      index: nextIdx,
      name: resolvedName,
      type,
      startTime,
      endTime: startTime,
      startFrame,
      endFrame: startFrame,
      skipAnimations,
    };
    return this;
  }

  finalizeSections() {
    const durationInFrames = Math.max(1, framesFromTimeSec(this.time, this.fps));
    const maxFrame = durationInFrames - 1;

    if (this._openSection !== null) {
      const endTime = this.time;
      if (endTime - this._openSection.startTime <= TIME_EPS && this.sections.length > 0) {
        const emptySec = {
          ...this._openSection,
          endTime,
          endFrame: Math.min(maxFrame, this._openSection.startFrame),
        };
        this.skippedSections.push(emptySec);
        this._lastEmptySection = emptySec;
      } else {
        const startFrame = Math.min(maxFrame, this._openSection.startFrame);
        const rawEnd = framesFromTimeSec(endTime, this.fps) - 1;
        const endFrame = Math.min(maxFrame, Math.max(startFrame, rawEnd));
        this.sections.push({
          ...this._openSection,
          index: this.sections.length,
          endTime,
          startFrame,
          endFrame,
        });
      }
      this._openSection = null;
    } else if (this.sections.length === 0) {
      if (this._lastEmptySection) {
        this.sections.push({
          ...this._lastEmptySection,
          index: 0,
          startTime: 0,
          endTime: this.time,
          startFrame: 0,
          endFrame: maxFrame,
        });
      } else {
        this.sections.push({
          index: 0,
          name: 'default',
          type: 'default',
          startTime: 0,
          endTime: this.time,
          startFrame: 0,
          endFrame: maxFrame,
          skipAnimations: false,
        });
      }
    }

    // Re-index and ensure every finalized section's frame bounds lie strictly in [0, durationInFrames - 1]
    for (let i = 0; i < this.sections.length; i++) {
      const sec = this.sections[i];
      sec.index = i;
      sec.startFrame = Math.min(maxFrame, Math.max(0, sec.startFrame));
      sec.endFrame = Math.min(maxFrame, Math.max(sec.startFrame, sec.endFrame));
    }

    this.timeline.durationOverride = durationInFrames / this.fps;
    this._finalized = true;
    return {
      durationInFrames,
      sections: this.getSections(),
    };
  }

  getSections() {
    return this.sections.map((s) => ({ ...s }));
  }

  getSection(nameOrIndex) {
    return resolveSceneSection(this.sections, nameOrIndex);
  }

  async run() {
    await this.setup();
    try {
      await this.construct();
    } finally {
      await this.teardown();
    }
    const finalized = this.finalizeSections();
    this.timeline.bake();
    return finalized;
  }
}

/**
 * Convert a `Scene` subclass or `(scene, ctx) => void | Promise<void>` factory function
 * into a 100% standard Fremion scene definition compatible with `Composition`, `resolveSceneMetadata`,
 * `fremion render`, `fremion audit`, and Browser Studio.
 */
export function defineScene(SceneClassOrFactory, meta = {}) {
  if (typeof SceneClassOrFactory !== 'function') {
    throw new TypeError(
      `defineScene requires a Scene subclass or factory function, got ${SceneClassOrFactory === null ? 'null' : typeof SceneClassOrFactory}`,
    );
  }
  const safeMeta = assertPlainOptions(meta, 'defineScene');
  const isClass = isSceneClass(SceneClassOrFactory);

  const id = String(
    safeMeta.id
    ?? SceneClassOrFactory.id
    ?? (SceneClassOrFactory.name && SceneClassOrFactory.name !== 'default' ? SceneClassOrFactory.name : 'fremion_scene'),
  ).normalize('NFC');
  const width = safeMeta.width ?? SceneClassOrFactory.width ?? LAYOUT.width;
  const height = safeMeta.height ?? SceneClassOrFactory.height ?? LAYOUT.height;
  const fps = safeMeta.fps ?? SceneClassOrFactory.fps ?? LAYOUT.fps;
  const defaultProps = safeMeta.defaultProps ?? SceneClassOrFactory.defaultProps ?? {};
  const explicitDurationInFrames = safeMeta.durationInFrames ?? SceneClassOrFactory.durationInFrames;

  if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0) {
    throw new RangeError(`defineScene width must be a finite positive number, got ${width}`);
  }
  if (typeof height !== 'number' || !Number.isFinite(height) || height <= 0) {
    throw new RangeError(`defineScene height must be a finite positive number, got ${height}`);
  }
  if (typeof fps !== 'number' || !Number.isFinite(fps) || fps <= 0) {
    throw new RangeError(`defineScene fps must be a finite positive number, got ${fps}`);
  }
  if (
    explicitDurationInFrames !== undefined
    && (!Number.isInteger(explicitDurationInFrames) || explicitDurationInFrames < 1)
  ) {
    throw new RangeError(`defineScene durationInFrames must be an integer >= 1, got ${explicitDurationInFrames}`);
  }

  async function runSceneInstance(ctx) {
    const scene = isClass ? new SceneClassOrFactory(ctx) : new Scene(ctx);
    await scene.setup();
    try {
      if (isClass) {
        await scene.construct();
      } else {
        await SceneClassOrFactory(scene, ctx);
      }
    } finally {
      await scene.teardown();
    }
    const finalized = scene.finalizeSections();
    return { scene, ...finalized };
  }

  async function calculateMetadata(metaCtx = {}) {
    const effWidth = metaCtx.width ?? width;
    const effHeight = metaCtx.height ?? height;
    const effFps = metaCtx.fps ?? fps;
    const effProps = { ...defaultProps, ...(metaCtx.props ?? {}) };

    const dryStage = new Stage({ width: effWidth, height: effHeight, fps: effFps, seed: 1337 });
    const dryTimeline = new Timeline({ fps: effFps, seed: 1337, width: effWidth, height: effHeight });
    dryTimeline.registerRoot(dryStage.root);
    dryTimeline.registerRoot(dryStage.hud);
    dryTimeline.registerCamera(dryStage.camera);

    const dryAudio = {
      addSfx: (cue, time) => dryTimeline.sfx(cue, time),
      addVoiceover: (track) => dryTimeline.addVoice(track),
      addVoice: (track) => dryTimeline.addVoice(track),
      addBgm: (track) => dryTimeline.addBgm(track),
      addAmbientScore: (sc, opts) => dryTimeline.addAmbientScore(sc, opts),
    };

    const { durationInFrames: computedFrames, sections } = await runSceneInstance({
      stage: dryStage,
      timeline: dryTimeline,
      audio: dryAudio,
      camera: dryStage.camera,
      props: effProps,
      width: effWidth,
      height: effHeight,
      fps: effFps,
      seed: 1337,
    });

    const finalDuration = explicitDurationInFrames !== undefined ? explicitDurationInFrames : computedFrames;
    const clampedSections = sections.map((sec) => ({
      ...sec,
      startFrame: Math.min(finalDuration - 1, Math.max(0, sec.startFrame)),
      endFrame: Math.min(finalDuration - 1, Math.max(Math.min(finalDuration - 1, sec.startFrame), sec.endFrame)),
    }));

    return {
      id,
      width: effWidth,
      height: effHeight,
      fps: effFps,
      durationInFrames: finalDuration,
      sections: clampedSections,
    };
  }

  async function setup(ctx) {
    const { scene, durationInFrames: computedFrames, sections } = await runSceneInstance(ctx);
    const effectiveFrames = explicitDurationInFrames ?? ctx.durationInFrames ?? computedFrames;
    if (ctx.timeline && Number.isInteger(effectiveFrames) && effectiveFrames >= 1) {
      ctx.timeline.durationOverride = effectiveFrames / ctx.fps;
    }
    ctx.scene = scene;
    ctx.sections = sections;
    return scene;
  }

  return {
    id,
    width,
    height,
    fps,
    ...(explicitDurationInFrames !== undefined ? { durationInFrames: explicitDurationInFrames } : {}),
    defaultProps: { ...defaultProps },
    sections: [],
    calculateMetadata,
    setup,
    SceneClass: isClass ? SceneClassOrFactory : Scene,
  };
}

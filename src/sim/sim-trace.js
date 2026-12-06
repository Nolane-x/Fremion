/**
 * Pre-Baked Deterministic Simulation Trace (`SimTrace`)
 *
 * Immutable typed-array storage + O(1) integer-frame readout + fractional-frame
 * linear/shortest-angle interpolation + 64-bit FNV-1a browser-safe hashing +
 * spatial/harmonic SFX binding onto `Timeline`.
 *
 * Constitutional laws:
 * - 100% browser-safe pure JS ESM (zero static `node:*`, zero unseeded randomness, zero wall-clock timers).
 * - All user-facing strings normalized via `.normalize('NFC')`.
 * - Simulation nodes store `SimTrace` on `_trace` + non-enumerable `get trace()` so
 *   `Node.captureInitialState()` / `ShutterMotionBlur` never clone megabyte buffers per seek.
 */

import { clamp, lerp, resolveEasing } from '../core/easing.js';
import { LAYOUT } from '../core/palette.js';
import { transformPoint } from '../core/node.js';
import { isFoleyPreset, resolveFoleyPreset } from '../audio/foley.js';
import { computeSpatialPan, DEFAULT_MAX_AUTO_PAN } from '../audio/spatial.js';

const TWO_PI = Math.PI * 2;
const FNV1A_64_OFFSET = 0xcbf29ce484222325n;
const FNV1A_64_PRIME = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;

export const SIM_EVENT_TYPES = Object.freeze([
  'collision',
  'bounce',
  'merge',
  'swap',
  'converge',
  'pivot',
  'visit',
  'epoch',
]);

export const SIM_PITCH_SCALES = Object.freeze({
  none: Object.freeze([0]),
  fixed: Object.freeze([0]),
  pentatonic: Object.freeze([0, 2, 4, 7, 9]),
  major: Object.freeze([0, 2, 4, 5, 7, 9, 11]),
  minor: Object.freeze([0, 2, 3, 5, 7, 8, 10]),
  chromatic: Object.freeze([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]),
});

export const DEFAULT_EVENT_PRESET_MAP = Object.freeze({
  collision: 'impact',
  bounce: 'pop',
  merge: 'chime',
  swap: 'tick',
  converge: 'uiConfirm',
  pivot: 'click',
  visit: 'tick',
  epoch: 'ping',
});

const AUTO_ANGLE_CHANNEL_NAMES = new Set(['angle', 'rotation', 'theta', 'heading', 'phi']);
const COOLDOWN_SCOPES = new Set(['type', 'global', 'entity']);
const VOLUME_CURVES = new Set(['linear', 'sqrt', 'quadratic']);
const PITCH_MODES = new Set([
  'none',
  'fixed',
  'pentatonic',
  'major',
  'minor',
  'chromatic',
  'linear',
  'magnitude',
]);

/**
 * Signed shortest angular difference from `fromRad` to `toRad` in (-PI, PI].
 */
export function shortestAngleDelta(fromRad, toRad) {
  if (!Number.isFinite(fromRad) || !Number.isFinite(toRad)) {
    throw new RangeError(`shortestAngleDelta expects finite angles, got (${fromRad}, ${toRad})`);
  }
  let d = (toRad - fromRad) % TWO_PI;
  if (d > Math.PI) d -= TWO_PI;
  if (d <= -Math.PI) d += TWO_PI;
  return d === 0 ? 0 : d;
}

/**
 * Shortest-arc angular linear interpolation in radians.
 */
export function lerpAngle(fromRad, toRad, t) {
  if (!Number.isFinite(t)) {
    throw new RangeError(`lerpAngle expects finite t, got ${t}`);
  }
  return fromRad + shortestAngleDelta(fromRad, toRad) * t;
}

function normalizePosZero(n) {
  return n === 0 ? 0 : n;
}

function fnv1aMixByte(hash, byte) {
  return ((hash ^ BigInt(byte & 0xff)) * FNV1A_64_PRIME) & MASK_64;
}

function fnv1aMixUint32(hash, val) {
  const u = val >>> 0;
  let h = fnv1aMixByte(hash, u & 0xff);
  h = fnv1aMixByte(h, (u >>> 8) & 0xff);
  h = fnv1aMixByte(h, (u >>> 16) & 0xff);
  h = fnv1aMixByte(h, (u >>> 24) & 0xff);
  return h;
}

function fnv1aMixFloat64(hash, val, scratchView) {
  const num = Number.isFinite(val) ? (val === 0 ? 0 : val) : val;
  scratchView.setFloat64(0, num, true);
  let h = fnv1aMixUint32(hash, scratchView.getUint32(0, true));
  h = fnv1aMixUint32(h, scratchView.getUint32(4, true));
  return h;
}

function fnv1aMixString(hash, str) {
  const s = String(str ?? '').normalize('NFC');
  let h = fnv1aMixUint32(hash, s.length);
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    h = fnv1aMixByte(h, code & 0xff);
    h = fnv1aMixByte(h, (code >>> 8) & 0xff);
  }
  return h;
}

function normalizeSimEvent(raw, idx, fps) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new TypeError(`SimTrace event at index ${idx} must be an object`);
  }
  if (typeof raw.type !== 'string' || raw.type.trim().length === 0) {
    throw new TypeError(`SimTrace event at index ${idx} requires a non-empty string "type"`);
  }
  const type = raw.type.normalize('NFC').trim();

  let frame;
  let time;
  if (raw.frame !== undefined && raw.frame !== null) {
    if (typeof raw.frame !== 'number' || !Number.isFinite(raw.frame) || raw.frame < 0) {
      throw new RangeError(`SimTrace event[${idx}].frame must be a finite number >= 0, got ${raw.frame}`);
    }
    frame = Math.round(raw.frame);
    if (raw.time !== undefined && raw.time !== null) {
      if (typeof raw.time !== 'number' || !Number.isFinite(raw.time) || raw.time < 0) {
        throw new RangeError(`SimTrace event[${idx}].time must be a finite number >= 0, got ${raw.time}`);
      }
      time = raw.time;
    } else {
      time = frame / fps;
    }
  } else if (raw.time !== undefined && raw.time !== null) {
    if (typeof raw.time !== 'number' || !Number.isFinite(raw.time) || raw.time < 0) {
      throw new RangeError(`SimTrace event[${idx}].time must be a finite number >= 0, got ${raw.time}`);
    }
    time = raw.time;
    frame = Math.round(time * fps);
  } else {
    throw new RangeError(`SimTrace event[${idx}] must specify finite "frame" or "time"`);
  }

  const out = {
    type,
    frame,
    time: normalizePosZero(time),
  };

  for (const numField of ['x', 'y', 'vx', 'vy', 'magnitude', 'impulse', 'speed', 'intensity', 'value', 'pitch', 'pitchValue', 'volume', 'pan', 'duration', 'reverb']) {
    if (raw[numField] !== undefined && raw[numField] !== null) {
      if (typeof raw[numField] !== 'number' || !Number.isFinite(raw[numField])) {
        throw new RangeError(`SimTrace event[${idx}].${numField} must be a finite number, got ${raw[numField]}`);
      }
      if (numField === 'duration' && raw[numField] < 0) {
        throw new RangeError(`SimTrace event[${idx}].duration must be >= 0, got ${raw[numField]}`);
      }
      out[numField] = normalizePosZero(raw[numField]);
    }
  }

  for (const intField of ['entityA', 'entityB', 'entityId', 'pitchStep', 'pitchIndex', 'step', 'rank', 'level']) {
    if (raw[intField] !== undefined && raw[intField] !== null) {
      if (typeof raw[intField] === 'number') {
        if (!Number.isFinite(raw[intField])) {
          throw new RangeError(`SimTrace event[${idx}].${intField} must be finite`);
        }
        out[intField] = Math.trunc(raw[intField]);
      } else if (typeof raw[intField] === 'string') {
        out[intField] = raw[intField].normalize('NFC');
      } else {
        throw new TypeError(`SimTrace event[${idx}].${intField} must be a number or string`);
      }
    }
  }

  if (raw.label !== undefined && raw.label !== null) {
    out.label = String(raw.label).normalize('NFC');
  }
  if (raw.preset !== undefined && raw.preset !== null) {
    out.preset = String(raw.preset).normalize('NFC');
  }

  return Object.freeze(out);
}

function parseChannelsSpec(channelsOpt, strideOpt, angleChannelsOpt, discreteChannelsOpt) {
  let rawChannels = channelsOpt;
  let stride = strideOpt;

  if (rawChannels === undefined || rawChannels === null) {
    if (stride === undefined || stride === null) {
      throw new RangeError('SimTrace requires either "channels" or "stride"');
    }
    if (!Number.isInteger(stride) || stride < 1) {
      throw new RangeError(`SimTrace stride must be an integer >= 1, got ${stride}`);
    }
    rawChannels = Array.from({ length: stride }, (_, i) => `ch${i}`);
  } else {
    if (!Array.isArray(rawChannels) || rawChannels.length === 0) {
      throw new RangeError('SimTrace channels must be a non-empty array');
    }
    if (stride !== undefined && stride !== null) {
      if (!Number.isInteger(stride) || stride < 1) {
        throw new RangeError(`SimTrace stride must be an integer >= 1, got ${stride}`);
      }
      if (rawChannels.length !== stride) {
        throw new RangeError(
          `SimTrace channels.length (${rawChannels.length}) must match stride (${stride})`,
        );
      }
    } else {
      stride = rawChannels.length;
    }
  }

  const channelNames = [];
  const channelToIndex = new Map();
  const angleSet = new Set();
  const discreteSet = new Set();

  for (let i = 0; i < rawChannels.length; i++) {
    const entry = rawChannels[i];
    let name;
    if (typeof entry === 'string') {
      name = entry.normalize('NFC').trim();
    } else if (entry && typeof entry === 'object' && typeof entry.name === 'string') {
      name = entry.name.normalize('NFC').trim();
      if (entry.angle === true || entry.type === 'angle') {
        angleSet.add(i);
      } else if (entry.discrete === true || entry.type === 'discrete') {
        discreteSet.add(i);
      }
    } else {
      throw new TypeError(`SimTrace channel at index ${i} must be a non-empty string or { name } descriptor`);
    }

    if (!name) {
      throw new RangeError(`SimTrace channel at index ${i} must be non-empty`);
    }
    if (channelToIndex.has(name)) {
      throw new RangeError(`SimTrace duplicate channel name "${name}"`);
    }
    channelToIndex.set(name, i);
    channelNames.push(name);
  }

  if (angleChannelsOpt !== undefined && angleChannelsOpt !== null) {
    if (angleChannelsOpt === false) {
      angleSet.clear();
    } else if (Array.isArray(angleChannelsOpt) || angleChannelsOpt instanceof Set) {
      angleSet.clear();
      for (const item of angleChannelsOpt) {
        if (typeof item === 'number') {
          if (!Number.isInteger(item) || item < 0 || item >= stride) {
            throw new RangeError(`SimTrace angleChannels index ${item} out of range [0, ${stride - 1}]`);
          }
          angleSet.add(item);
        } else if (typeof item === 'string') {
          const norm = item.normalize('NFC').trim();
          const idx = channelToIndex.get(norm);
          if (idx === undefined) {
            throw new RangeError(`SimTrace angleChannels unknown channel "${norm}"`);
          }
          angleSet.add(idx);
        } else {
          throw new TypeError('SimTrace angleChannels items must be channel names or integer indices');
        }
      }
    } else {
      throw new TypeError('SimTrace angleChannels must be an Array, Set, or false');
    }
  } else {
    for (let i = 0; i < channelNames.length; i++) {
      if (!discreteSet.has(i) && AUTO_ANGLE_CHANNEL_NAMES.has(channelNames[i].toLowerCase())) {
        angleSet.add(i);
      }
    }
  }

  if (discreteChannelsOpt !== undefined && discreteChannelsOpt !== null) {
    if (!Array.isArray(discreteChannelsOpt) && !(discreteChannelsOpt instanceof Set)) {
      throw new TypeError('SimTrace discreteChannels must be an Array or Set');
    }
    for (const item of discreteChannelsOpt) {
      if (typeof item === 'number') {
        if (!Number.isInteger(item) || item < 0 || item >= stride) {
          throw new RangeError(`SimTrace discreteChannels index ${item} out of range [0, ${stride - 1}]`);
        }
        if (angleSet.has(item)) {
          throw new RangeError(`Channel "${channelNames[item]}" cannot be both angle and discrete`);
        }
        discreteSet.add(item);
      } else if (typeof item === 'string') {
        const norm = item.normalize('NFC').trim();
        const idx = channelToIndex.get(norm);
        if (idx === undefined) {
          throw new RangeError(`SimTrace discreteChannels unknown channel "${norm}"`);
        }
        if (angleSet.has(idx)) {
          throw new RangeError(`Channel "${norm}" cannot be both angle and discrete`);
        }
        discreteSet.add(idx);
      } else {
        throw new TypeError('SimTrace discreteChannels items must be channel names or integer indices');
      }
    }
  }

  const angleMask = new Uint8Array(stride);
  const discreteMask = new Uint8Array(stride);
  const angleChannelNames = [];
  const discreteChannelNames = [];
  for (let i = 0; i < stride; i++) {
    if (angleSet.has(i)) {
      angleMask[i] = 1;
      angleChannelNames.push(channelNames[i]);
    }
    if (discreteSet.has(i)) {
      discreteMask[i] = 1;
      discreteChannelNames.push(channelNames[i]);
    }
  }

  return {
    stride,
    channelNames: Object.freeze(channelNames),
    channelToIndex,
    angleMask,
    discreteMask,
    angleChannelNames: Object.freeze(angleChannelNames),
    discreteChannelNames: Object.freeze(discreteChannelNames),
  };
}

function buildSpatialProxyTarget(ev, node, camera = null) {
  const localX = Number.isFinite(ev.x) ? ev.x : 0;
  const localY = Number.isFinite(ev.y) ? ev.y : 0;
  return {
    x: localX,
    y: localY,
    parallax: node ? undefined : 1,
    _camera: camera ?? null,
    get _stage() {
      return node?._stage ?? null;
    },
    getEffectiveParallax() {
      if (node && typeof node.getEffectiveParallax === 'function') {
        return node.getEffectiveParallax();
      }
      return node?.parallax ?? 1;
    },
    getWorldPosition() {
      if (node && typeof node.getWorldMatrix === 'function') {
        return transformPoint(node.getWorldMatrix(), localX, localY);
      }
      if (node && typeof node.getWorldPosition === 'function') {
        const np = node.getWorldPosition();
        return { x: np.x + localX, y: np.y + localY };
      }
      return { x: localX, y: localY };
    },
    getWorldBounds() {
      const wp = this.getWorldPosition();
      return { x: wp.x, y: wp.y, width: 0, height: 0 };
    },
    getScreenBounds(cam, width = LAYOUT.width, height = LAYOUT.height, t = 0) {
      const wp = this.getWorldPosition();
      const parallax = this.getEffectiveParallax();
      const sp = cam
        ? cam.worldToScreen(wp.x, wp.y, width, height, t, parallax)
        : { x: width * 0.5 + wp.x, y: height * 0.5 + wp.y };
      return { x: sp.x, y: sp.y, width: 0, height: 0 };
    },
  };
}

export class SimTrace {
  constructor(opts) {
    if (!opts || typeof opts !== 'object' || Array.isArray(opts)) {
      throw new TypeError('SimTrace constructor requires an options object');
    }

    const fps = opts.fps ?? LAYOUT.fps;
    if (typeof fps !== 'number' || !Number.isFinite(fps) || fps <= 0) {
      throw new RangeError(`SimTrace fps must be a finite number > 0, got ${fps}`);
    }

    const rawDuration = opts.durationInFrames;
    const rawFrameCount = opts.frameCount;
    if (rawDuration === undefined && rawFrameCount === undefined) {
      throw new RangeError('SimTrace requires durationInFrames or frameCount');
    }

    if (rawDuration !== undefined) {
      if (!Number.isInteger(rawDuration) || rawDuration < 1) {
        throw new RangeError(`SimTrace durationInFrames must be an integer >= 1, got ${rawDuration}`);
      }
    }
    if (rawFrameCount !== undefined) {
      if (!Number.isInteger(rawFrameCount) || rawFrameCount < 1) {
        throw new RangeError(`SimTrace frameCount must be an integer >= 1, got ${rawFrameCount}`);
      }
    }
    if (rawDuration !== undefined && rawFrameCount !== undefined && rawDuration !== rawFrameCount) {
      throw new RangeError(
        `SimTrace frameCount (${rawFrameCount}) must equal durationInFrames (${rawDuration})`,
      );
    }

    const durationInFrames = rawDuration ?? rawFrameCount;
    const frameCount = rawFrameCount ?? rawDuration;

    const entityCount = opts.entityCount ?? 1;
    if (!Number.isInteger(entityCount) || entityCount < 0) {
      throw new RangeError(`SimTrace entityCount must be an integer >= 0, got ${entityCount}`);
    }

    const spec = parseChannelsSpec(
      opts.channels,
      opts.stride,
      opts.angleChannels,
      opts.discreteChannels,
    );
    const { stride } = spec;

    const expectedLen = frameCount * entityCount * stride;
    let data;
    if (opts.data !== undefined && opts.data !== null) {
      if (!(opts.data instanceof Float32Array)) {
        throw new TypeError('SimTrace data must be a Float32Array');
      }
      if (opts.data.length !== expectedLen) {
        throw new RangeError(
          `SimTrace data.length (${opts.data.length}) must equal frameCount * entityCount * stride (${expectedLen})`,
        );
      }
      data = new Float32Array(opts.data);
    } else {
      data = new Float32Array(expectedLen);
    }

    let metaData = null;
    let metaStride = 0;
    if (opts.metaData !== undefined && opts.metaData !== null) {
      if (!(opts.metaData instanceof Int32Array)) {
        throw new TypeError('SimTrace metaData must be an Int32Array');
      }
      const perFrameEntities = frameCount * entityCount;
      if (opts.metaStride !== undefined && opts.metaStride !== null) {
        if (!Number.isInteger(opts.metaStride) || opts.metaStride < 1) {
          throw new RangeError(`SimTrace metaStride must be an integer >= 1, got ${opts.metaStride}`);
        }
        metaStride = opts.metaStride;
        const expectedMetaLen = perFrameEntities * metaStride;
        if (opts.metaData.length !== expectedMetaLen) {
          throw new RangeError(
            `SimTrace metaData.length (${opts.metaData.length}) must equal frameCount * entityCount * metaStride (${expectedMetaLen})`,
          );
        }
      } else if (perFrameEntities === 0) {
        if (opts.metaData.length !== 0) {
          throw new RangeError(`SimTrace metaData.length must be 0 when frameCount * entityCount is 0`);
        }
        metaStride = 1;
      } else {
        if (opts.metaData.length === 0 || opts.metaData.length % perFrameEntities !== 0) {
          throw new RangeError(
            `SimTrace metaData.length (${opts.metaData.length}) must be a positive multiple of frameCount * entityCount (${perFrameEntities})`,
          );
        }
        metaStride = opts.metaData.length / perFrameEntities;
      }
      metaData = new Int32Array(opts.metaData);
    }

    const rawEvents = opts.events ?? [];
    if (!Array.isArray(rawEvents)) {
      throw new TypeError('SimTrace events must be an Array');
    }
    const indexedEvents = rawEvents.map((ev, idx) => ({
      idx,
      ev: normalizeSimEvent(ev, idx, fps),
    }));
    indexedEvents.sort((a, b) => (a.ev.time - b.ev.time) || (a.ev.frame - b.ev.frame) || (a.idx - b.idx));
    const events = Object.freeze(indexedEvents.map((item) => item.ev));

    const seedRaw = opts.seed ?? 1337;
    if (typeof seedRaw !== 'number' || !Number.isFinite(seedRaw)) {
      throw new TypeError(`SimTrace seed must be a finite number, got ${seedRaw}`);
    }
    const seed = seedRaw >>> 0;

    this.fps = fps;
    this.durationInFrames = durationInFrames;
    this.frameCount = frameCount;
    this.entityCount = entityCount;
    this.stride = stride;
    this.channels = spec.channelNames;
    this.angleChannels = spec.angleChannelNames;
    this.discreteChannels = spec.discreteChannelNames;
    this.metaStride = metaStride;
    this.seed = seed;
    this.durationSec = frameCount / fps;

    this._channelToIndex = spec.channelToIndex;
    this._angleMask = spec.angleMask;
    this._discreteMask = spec.discreteMask;
    this._data = data;
    this._metaData = metaData;
    this._events = events;
    this._frameStride = entityCount * stride;
    this._metaFrameStride = entityCount * metaStride;

    Object.freeze(this);
  }

  get data() {
    return this._data;
  }

  get metaData() {
    return this._metaData;
  }

  get events() {
    return this._events;
  }

  getChannelIndex(channel) {
    if (typeof channel === 'number') {
      if (!Number.isInteger(channel) || channel < 0 || channel >= this.stride) {
        throw new RangeError(`Channel index ${channel} out of range [0, ${this.stride - 1}]`);
      }
      return channel;
    }
    if (typeof channel === 'string') {
      const idx = this._channelToIndex.get(channel.normalize('NFC').trim());
      if (idx === undefined) {
        throw new RangeError(`Unknown SimTrace channel "${channel}"`);
      }
      return idx;
    }
    throw new TypeError(`SimTrace channel must be a string or integer index, got ${typeof channel}`);
  }

  _clampFrameIndex(frame) {
    if (typeof frame !== 'number' || !Number.isFinite(frame)) {
      throw new RangeError(`SimTrace frame must be a finite number, got ${frame}`);
    }
    return clamp(Math.round(frame), 0, this.frameCount - 1);
  }

  _assertEntityIndex(entityIdx) {
    if (!Number.isInteger(entityIdx) || entityIdx < 0 || entityIdx >= this.entityCount) {
      throw new RangeError(`SimTrace entityIdx ${entityIdx} out of range [0, ${this.entityCount - 1}]`);
    }
  }

  getFrameOffset(frame) {
    return this._clampFrameIndex(frame) * this._frameStride;
  }

  readChannel(frame, entityIdx, channel) {
    const f = this._clampFrameIndex(frame);
    this._assertEntityIndex(entityIdx);
    const chIdx = this.getChannelIndex(channel);
    return this._data[f * this._frameStride + entityIdx * this.stride + chIdx];
  }

  _buildReadout({ frame, frame0, frame1, alpha, time, values, metaValues }) {
    const trace = this;
    return {
      frame,
      frame0,
      frame1,
      alpha,
      time,
      entityCount: this.entityCount,
      stride: this.stride,
      channels: this.channels,
      values,
      metaValues,
      get(entityIdx, channel) {
        trace._assertEntityIndex(entityIdx);
        const chIdx = trace.getChannelIndex(channel);
        return values[entityIdx * trace.stride + chIdx];
      },
      getEntity(entityIdx) {
        trace._assertEntityIndex(entityIdx);
        const base = entityIdx * trace.stride;
        const obj = {};
        for (let c = 0; c < trace.stride; c++) {
          Object.defineProperty(obj, trace.channels[c], {
            value: values[base + c],
            enumerable: true,
            writable: true,
            configurable: true,
          });
        }
        if (metaValues && trace.metaStride > 0) {
          const mBase = entityIdx * trace.metaStride;
          obj._meta = metaValues.slice(mBase, mBase + trace.metaStride);
        }
        return obj;
      },
    };
  }

  sampleAtFrame(frame, opts = {}) {
    if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('SimTrace.sampleAtFrame opts must be an object');
    }
    const f = this._clampFrameIndex(frame);
    const offset = f * this._frameStride;
    const len = this._frameStride;

    let values;
    if (opts?.out) {
      if (!(opts.out instanceof Float32Array) || opts.out.length < len) {
        throw new RangeError(`SimTrace.sampleAtFrame opts.out must be a Float32Array of length >= ${len}`);
      }
      opts.out.set(this._data.subarray(offset, offset + len));
      values = opts.out;
    } else if (opts?.view === true) {
      values = this._data.subarray(offset, offset + len);
    } else {
      values = this._data.slice(offset, offset + len);
    }

    let metaValues = null;
    if (this._metaData) {
      const mOffset = f * this._metaFrameStride;
      const mLen = this._metaFrameStride;
      metaValues = opts?.view === true
        ? this._metaData.subarray(mOffset, mOffset + mLen)
        : this._metaData.slice(mOffset, mOffset + mLen);
    }

    return this._buildReadout({
      frame: f,
      frame0: f,
      frame1: f,
      alpha: 0,
      time: f / this.fps,
      values,
      metaValues,
    });
  }

  sampleAtTime(tSub, opts = {}) {
    if (typeof tSub !== 'number' || !Number.isFinite(tSub)) {
      throw new RangeError(`SimTrace.sampleAtTime expects a finite timestamp tSub, got ${tSub}`);
    }
    if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('SimTrace.sampleAtTime opts must be an object');
    }

    let clampedFrame = clamp(tSub * this.fps, 0, this.frameCount - 1);
    const nearestFrame = Math.round(clampedFrame);
    if (Math.abs(clampedFrame - nearestFrame) <= 1e-9) {
      clampedFrame = nearestFrame;
    }
    const f0 = Math.floor(clampedFrame);
    const f1 = Math.min(this.frameCount - 1, Math.ceil(clampedFrame));
    const alpha = f1 === f0 ? 0 : clampedFrame - f0;

    const len = this._frameStride;
    const offset0 = f0 * len;
    const isExactFrame = alpha <= 1e-9 || f0 === f1;
    let values;
    if (opts?.out) {
      if (!(opts.out instanceof Float32Array) || opts.out.length < len) {
        throw new RangeError(`SimTrace.sampleAtTime opts.out must be a Float32Array of length >= ${len}`);
      }
      values = opts.out;
      if (isExactFrame) {
        values.set(this._data.subarray(offset0, offset0 + len));
      }
    } else if (isExactFrame && opts?.view === true) {
      values = this._data.subarray(offset0, offset0 + len);
    } else {
      values = new Float32Array(len);
      if (isExactFrame) {
        values.set(this._data.subarray(offset0, offset0 + len));
      }
    }

    if (!isExactFrame) {
      const offset1 = f1 * len;
      const stride = this.stride;
      for (let e = 0; e < this.entityCount; e++) {
        const base = e * stride;
        const idx0 = offset0 + base;
        const idx1 = offset1 + base;
        for (let c = 0; c < stride; c++) {
          const v0 = this._data[idx0 + c];
          const v1 = this._data[idx1 + c];
          if (this._angleMask[c] === 1) {
            values[base + c] = lerpAngle(v0, v1, alpha);
          } else if (this._discreteMask[c] === 1) {
            values[base + c] = alpha >= 0.5 ? v1 : v0;
          } else {
            values[base + c] = v0 + (v1 - v0) * alpha;
          }
        }
      }
    }

    let metaValues = null;
    if (this._metaData) {
      const mf = alpha >= 0.5 ? f1 : f0;
      const mOffset = mf * this._metaFrameStride;
      metaValues = isExactFrame && opts?.view === true
        ? this._metaData.subarray(mOffset, mOffset + this._metaFrameStride)
        : this._metaData.slice(mOffset, mOffset + this._metaFrameStride);
    }

    return this._buildReadout({
      frame: alpha >= 0.5 ? f1 : f0,
      frame0: f0,
      frame1: f1,
      alpha,
      time: clampedFrame / this.fps,
      values,
      metaValues,
    });
  }

  getEventsInRange(startTime = 0, endTime = this.durationSec, types = null) {
    if (typeof startTime !== 'number' || !Number.isFinite(startTime)) {
      throw new RangeError(`getEventsInRange startTime must be finite, got ${startTime}`);
    }
    if (typeof endTime !== 'number' || !Number.isFinite(endTime) || endTime < startTime) {
      throw new RangeError(`getEventsInRange endTime (${endTime}) must be finite and >= startTime (${startTime})`);
    }
    let typeFilter = null;
    if (types !== undefined && types !== null) {
      if (!Array.isArray(types) && !(types instanceof Set)) {
        throw new TypeError('getEventsInRange types must be an Array or Set');
      }
      typeFilter = new Set(Array.from(types, (t) => String(t).normalize('NFC').trim()));
    }

    const out = [];
    for (const ev of this._events) {
      if (ev.time < startTime - 1e-9 || ev.time > endTime + 1e-9) continue;
      if (typeFilter && !typeFilter.has(ev.type)) continue;
      out.push(ev);
    }
    return out;
  }

  validate() {
    let nonFiniteCount = 0;
    let firstNonFinite = null;

    if (this.entityCount > 0 && this.stride > 0) {
      const frameStride = this._frameStride;
      for (let i = 0; i < this._data.length; i++) {
        const val = this._data[i];
        if (!Number.isFinite(val)) {
          nonFiniteCount++;
          if (!firstNonFinite) {
            const frame = Math.floor(i / frameStride);
            const rem = i - frame * frameStride;
            const entity = Math.floor(rem / this.stride);
            const channelIdx = rem - entity * this.stride;
            firstNonFinite = {
              frame,
              entity,
              channel: this.channels[channelIdx],
              value: val,
            };
          }
        }
      }
    }

    return {
      valid: nonFiniteCount === 0,
      nonFiniteCount,
      firstNonFinite,
    };
  }

  /**
   * Browser-safe 64-bit FNV-1a hash over trace header, typed buffers (canonical IEEE-754 bits),
   * and normalized event sequence. Zero `node:crypto` dependency.
   */
  computeHash() {
    let h = FNV1A_64_OFFSET;
    const scratchBuf = new ArrayBuffer(8);
    const scratchView = new DataView(scratchBuf);

    h = fnv1aMixFloat64(h, this.fps, scratchView);
    h = fnv1aMixUint32(h, this.durationInFrames);
    h = fnv1aMixUint32(h, this.frameCount);
    h = fnv1aMixUint32(h, this.entityCount);
    h = fnv1aMixUint32(h, this.stride);
    h = fnv1aMixUint32(h, this.metaStride);
    h = fnv1aMixUint32(h, this.seed);

    for (let i = 0; i < this.channels.length; i++) {
      h = fnv1aMixString(h, this.channels[i]);
      h = fnv1aMixByte(h, this._angleMask[i]);
      h = fnv1aMixByte(h, this._discreteMask[i]);
    }

    const dv = new DataView(this._data.buffer, this._data.byteOffset, this._data.byteLength);
    for (let i = 0; i < this._data.length; i++) {
      const val = this._data[i];
      if (val === 0) {
        h = fnv1aMixUint32(h, 0);
      } else {
        h = fnv1aMixUint32(h, dv.getUint32(i * 4, true));
      }
    }

    if (this._metaData) {
      h = fnv1aMixUint32(h, this._metaData.length);
      for (let i = 0; i < this._metaData.length; i++) {
        h = fnv1aMixUint32(h, this._metaData[i]);
      }
    } else {
      h = fnv1aMixUint32(h, 0);
    }

    h = fnv1aMixUint32(h, this._events.length);
    for (const ev of this._events) {
      h = fnv1aMixString(h, ev.type);
      h = fnv1aMixUint32(h, ev.frame);
      h = fnv1aMixFloat64(h, ev.time, scratchView);
      for (const k of ['x', 'y', 'vx', 'vy', 'magnitude', 'impulse', 'speed', 'intensity', 'value', 'pitch', 'pitchValue', 'volume', 'pan', 'duration', 'reverb']) {
        if (ev[k] !== undefined) {
          h = fnv1aMixString(h, k);
          h = fnv1aMixFloat64(h, ev[k], scratchView);
        }
      }
      for (const k of ['entityA', 'entityB', 'entityId', 'pitchStep', 'pitchIndex', 'step', 'rank', 'level', 'label', 'preset']) {
        if (ev[k] !== undefined) {
          h = fnv1aMixString(h, k);
          h = fnv1aMixString(h, typeof ev[k]);
          h = fnv1aMixString(h, String(ev[k]));
        }
      }
    }

    return h.toString(16).padStart(16, '0');
  }

  /**
   * Bind filtered `SimTrace.events` onto `timeline.sfx(...)` with magnitude volume scaling,
   * harmonic scale pitch mapping, cooldown deduplication, and SpatialPan targeting.
   */
  bindSfx(timeline, opts = {}) {
    if (!timeline || typeof timeline.sfx !== 'function') {
      throw new TypeError('SimTrace.bindSfx requires a Timeline instance with .sfx()');
    }
    if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('SimTrace.bindSfx opts must be an object');
    }
    const o = opts ?? {};

    const rawTypes = o.types ?? o.eventTypes ?? null;
    let allowedTypes = null;
    if (rawTypes !== null && rawTypes !== undefined) {
      if (!Array.isArray(rawTypes) && !(rawTypes instanceof Set)) {
        throw new TypeError('SimTrace.bindSfx types/eventTypes must be an Array or Set');
      }
      allowedTypes = new Set();
      for (const t of rawTypes) {
        if (typeof t !== 'string' || !t.trim()) {
          throw new TypeError('SimTrace.bindSfx event type filter entries must be non-empty strings');
        }
        allowedTypes.add(t.normalize('NFC').trim());
      }
    }

    const minIntervalSec = o.minIntervalSec ?? 0.04;
    if (typeof minIntervalSec !== 'number' || !Number.isFinite(minIntervalSec) || minIntervalSec < 0) {
      throw new RangeError(`SimTrace.bindSfx minIntervalSec must be >= 0, got ${minIntervalSec}`);
    }

    const cooldownScope = o.cooldownScope ?? 'type';
    if (!COOLDOWN_SCOPES.has(cooldownScope)) {
      throw new RangeError(`SimTrace.bindSfx unknown cooldownScope "${cooldownScope}"`);
    }

    const minVolume = o.minVolume ?? 0.15;
    const maxVolume = o.maxVolume ?? 0.85;
    const defaultVolume = o.defaultVolume ?? 0.65;
    for (const [label, v] of [['minVolume', minVolume], ['maxVolume', maxVolume], ['defaultVolume', defaultVolume]]) {
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) {
        throw new RangeError(`SimTrace.bindSfx ${label} must be in [0, 1], got ${v}`);
      }
    }
    if (minVolume > maxVolume) {
      throw new RangeError(`SimTrace.bindSfx minVolume (${minVolume}) cannot exceed maxVolume (${maxVolume})`);
    }

    const minMagnitude = o.minMagnitude ?? 0;
    const maxMagnitude = o.maxMagnitude ?? 1;
    const threshold = o.threshold ?? 0;
    if (!Number.isFinite(minMagnitude) || !Number.isFinite(maxMagnitude) || maxMagnitude <= minMagnitude) {
      throw new RangeError(`SimTrace.bindSfx requires finite minMagnitude < maxMagnitude`);
    }
    if (!Number.isFinite(threshold) || threshold < 0) {
      throw new RangeError(`SimTrace.bindSfx threshold must be >= 0, got ${threshold}`);
    }

    const volumeCurve = o.volumeCurve ?? 'linear';
    let volumeCurveFn;
    if (typeof volumeCurve === 'function') {
      volumeCurveFn = volumeCurve;
    } else if (volumeCurve === 'linear') {
      volumeCurveFn = (u) => u;
    } else if (volumeCurve === 'sqrt') {
      volumeCurveFn = (u) => Math.sqrt(u);
    } else if (volumeCurve === 'quadratic') {
      volumeCurveFn = (u) => u * u;
    } else {
      // Allow any Fremion canonical easing name, throwing loudly on unknown names
      volumeCurveFn = resolveEasing(volumeCurve);
    }

    const pitchMode = o.pitchMode ?? 'none';
    if (typeof o.pitchFn !== 'function' && !PITCH_MODES.has(pitchMode)) {
      throw new RangeError(`SimTrace.bindSfx unknown pitchMode "${pitchMode}"`);
    }
    const basePitch = o.basePitch ?? 1.0;
    const minPitch = o.minPitch ?? 0.25;
    const maxPitch = o.maxPitch ?? 4.0;
    if (!Number.isFinite(basePitch) || basePitch <= 0 || !Number.isFinite(minPitch) || minPitch <= 0 || !Number.isFinite(maxPitch) || maxPitch < minPitch) {
      throw new RangeError('SimTrace.bindSfx requires valid positive pitch bounds');
    }

    const pitchValueRange = o.pitchValueRange ?? [0, 1];
    if (!Array.isArray(pitchValueRange) || pitchValueRange.length !== 2 || !Number.isFinite(pitchValueRange[0]) || !Number.isFinite(pitchValueRange[1]) || pitchValueRange[1] <= pitchValueRange[0]) {
      throw new RangeError('SimTrace.bindSfx pitchValueRange must be [min, max] with min < max');
    }

    const timeOffset = o.at ?? o.timeOffset ?? 0;
    const playbackRate = o.playbackRate ?? 1.0;
    if (typeof timeOffset !== 'number' || !Number.isFinite(timeOffset) || timeOffset < 0) {
      throw new RangeError(`SimTrace.bindSfx timeOffset must be >= 0, got ${timeOffset}`);
    }
    if (typeof playbackRate !== 'number' || !Number.isFinite(playbackRate) || playbackRate <= 0) {
      throw new RangeError(`SimTrace.bindSfx playbackRate must be > 0, got ${playbackRate}`);
    }

    const defaultPreset = o.defaultPreset ?? 'click';
    if (typeof defaultPreset !== 'string' || !isFoleyPreset(defaultPreset)) {
      throw new RangeError(`SimTrace.bindSfx unknown defaultPreset "${defaultPreset}"`);
    }

    const presetMap = o.presetMap ?? {};
    if (typeof presetMap !== 'object' || presetMap === null || Array.isArray(presetMap)) {
      throw new TypeError('SimTrace.bindSfx presetMap must be a plain object');
    }
    for (const [evType, mapping] of Object.entries(presetMap)) {
      const pName = typeof mapping === 'string' ? mapping : mapping?.preset;
      const sampleId = typeof mapping === 'object' ? mapping?.sampleId : undefined;
      if (!sampleId && pName !== undefined && !isFoleyPreset(pName)) {
        throw new RangeError(`SimTrace.bindSfx unknown Foley preset "${pName}" in presetMap["${evType}"]`);
      }
    }

    const width = o.width ?? timeline.width ?? LAYOUT.width;
    const height = o.height ?? timeline.height ?? LAYOUT.height;
    const maxPan = o.maxPan ?? timeline.maxAutoPan ?? DEFAULT_MAX_AUTO_PAN;
    const autoPan = o.autoPan !== false;
    const maxEvents = o.maxEvents ?? Infinity;
    if (maxEvents !== Infinity && (!Number.isInteger(maxEvents) || maxEvents < 0)) {
      throw new RangeError(`SimTrace.bindSfx maxEvents must be a non-negative integer, got ${maxEvents}`);
    }
    if (o.pan !== undefined && o.pan !== null) {
      if (typeof o.pan !== 'number' && typeof o.pan !== 'function') {
        throw new TypeError(`SimTrace.bindSfx pan must be a number or function, got ${typeof o.pan}`);
      }
      if (typeof o.pan === 'number' && !Number.isFinite(o.pan)) {
        throw new RangeError(`SimTrace.bindSfx pan must be finite, got ${o.pan}`);
      }
    }

    const lastEmitByKey = new Map();
    const emittedEvents = [];
    let skippedCooldown = 0;
    let skippedFilter = 0;

    for (let i = 0; i < this._events.length; i++) {
      if (emittedEvents.length >= maxEvents) break;
      const ev = this._events[i];

      if (allowedTypes && !allowedTypes.has(ev.type)) {
        skippedFilter++;
        continue;
      }

      const rawMag = ev.magnitude ?? ev.impulse ?? ev.speed ?? ev.intensity;
      if (rawMag !== undefined && Math.abs(rawMag) < threshold) {
        skippedFilter++;
        continue;
      }

      const eventTime = Math.max(0, timeOffset + ev.time / playbackRate);
      if (minIntervalSec > 0) {
        let cdKey = '__global__';
        if (cooldownScope === 'type') {
          cdKey = ev.type;
        } else if (cooldownScope === 'entity') {
          cdKey = `${ev.type}:${ev.entityA ?? ev.entityId ?? ''}:${ev.entityB ?? ''}`;
        }
        const prevTime = lastEmitByKey.get(cdKey);
        if (prevTime !== undefined && eventTime - prevTime < minIntervalSec - 1e-9) {
          skippedCooldown++;
          continue;
        }
        lastEmitByKey.set(cdKey, eventTime);
      }

      const mapped = Object.hasOwn(presetMap, ev.type) ? presetMap[ev.type] : undefined;
      const mappedObj = typeof mapped === 'object' && mapped !== null ? mapped : null;
      const rawPreset = ev.preset
        ?? (typeof mapped === 'string' ? mapped : mappedObj?.preset)
        ?? DEFAULT_EVENT_PRESET_MAP[ev.type]
        ?? defaultPreset;
      const sampleId = mappedObj?.sampleId;
      const resolvedPreset = sampleId ? (rawPreset ?? 'sample') : (resolveFoleyPreset(rawPreset) ?? null);
      if (!sampleId && !resolvedPreset) {
        throw new RangeError(`SimTrace.bindSfx unknown Foley preset "${rawPreset}" for event type "${ev.type}"`);
      }

      let volume;
      if (ev.volume !== undefined) {
        volume = clamp(ev.volume, 0, 1);
      } else if (rawMag !== undefined) {
        const normMag = clamp((Math.abs(rawMag) - minMagnitude) / (maxMagnitude - minMagnitude), 0, 1);
        const rawCurved = volumeCurveFn(normMag);
        if (typeof rawCurved !== 'number' || !Number.isFinite(rawCurved)) {
          throw new RangeError(`SimTrace.bindSfx volumeCurve returned non-finite value: ${rawCurved}`);
        }
        const curved = clamp(rawCurved, 0, 1);
        volume = lerp(minVolume, maxVolume, curved);
      } else {
        volume = mappedObj?.volume ?? defaultVolume;
      }
      volume = clamp(volume, 0, 1);

      let pitch;
      if (typeof o.pitchFn === 'function') {
        pitch = o.pitchFn(ev, emittedEvents.length);
        if (typeof pitch !== 'number' || !Number.isFinite(pitch) || pitch <= 0) {
          throw new RangeError(`SimTrace.bindSfx pitchFn must return a finite positive number, got ${pitch}`);
        }
      } else if (ev.pitch !== undefined) {
        pitch = ev.pitch;
      } else if (pitchMode === 'none' || pitchMode === 'fixed') {
        const rawStep = ev.pitchStep ?? ev.pitchIndex;
        if (rawStep !== undefined && o.pitchMode === undefined) {
          const scale = SIM_PITCH_SCALES.pentatonic;
          const idx = Math.trunc(rawStep);
          const octave = Math.floor(idx / scale.length);
          const deg = ((idx % scale.length) + scale.length) % scale.length;
          const semitones = scale[deg] + octave * 12;
          pitch = basePitch * Math.pow(2, semitones / 12);
        } else {
          pitch = mappedObj?.pitch ?? basePitch;
        }
      } else if (pitchMode === 'linear') {
        const rawVal = ev.pitchValue ?? ev.value ?? (emittedEvents.length % 12) / 11;
        const norm = clamp((rawVal - pitchValueRange[0]) / (pitchValueRange[1] - pitchValueRange[0]), 0, 1);
        pitch = lerp(minPitch, maxPitch, norm);
      } else if (pitchMode === 'magnitude') {
        const magNorm = rawMag !== undefined
          ? clamp((Math.abs(rawMag) - minMagnitude) / (maxMagnitude - minMagnitude), 0, 1)
          : 0.5;
        pitch = lerp(minPitch, maxPitch, magNorm);
      } else {
        const scale = SIM_PITCH_SCALES[pitchMode];
        let stepIdx;
        if (ev.pitchStep !== undefined || ev.pitchIndex !== undefined || ev.rank !== undefined || ev.step !== undefined) {
          stepIdx = Math.trunc(ev.pitchStep ?? ev.pitchIndex ?? ev.rank ?? ev.step);
        } else if (ev.pitchValue !== undefined || ev.value !== undefined) {
          const rawVal = ev.pitchValue ?? ev.value;
          const norm = clamp((rawVal - pitchValueRange[0]) / (pitchValueRange[1] - pitchValueRange[0]), 0, 1);
          stepIdx = Math.round(norm * scale.length);
        } else {
          stepIdx = emittedEvents.length;
        }
        const octave = Math.floor(stepIdx / scale.length);
        const deg = ((stepIdx % scale.length) + scale.length) % scale.length;
        const semitones = scale[deg] + octave * 12;
        pitch = basePitch * Math.pow(2, semitones / 12);
      }
      pitch = clamp(Number.isFinite(pitch) ? pitch : basePitch, minPitch, maxPitch);

      const cue = {
        preset: resolvedPreset,
        volume,
        pitch,
        label: ev.label ?? `sim:${ev.type}`,
      };
      if (sampleId !== undefined) cue.sampleId = sampleId;
      if ((ev.duration ?? mappedObj?.duration ?? o.duration) !== undefined) {
        cue.duration = ev.duration ?? mappedObj?.duration ?? o.duration;
      }
      if ((ev.reverb ?? mappedObj?.reverb ?? o.reverb) !== undefined) {
        cue.reverb = ev.reverb ?? mappedObj?.reverb ?? o.reverb;
      }

      const sfxOpts = { at: eventTime, autoPan };
      if (typeof o.pan === 'function') {
        const pVal = o.pan(ev, emittedEvents.length);
        if (typeof pVal !== 'number' || !Number.isFinite(pVal)) {
          throw new RangeError(`SimTrace.bindSfx pan() must return a finite number, got ${pVal}`);
        }
        sfxOpts.pan = clamp(pVal, -1, 1);
      } else if (typeof o.pan === 'number') {
        sfxOpts.pan = clamp(o.pan, -1, 1);
      } else if (ev.pan !== undefined) {
        sfxOpts.pan = clamp(ev.pan, -1, 1);
      } else if (!autoPan) {
        sfxOpts.pan = 0;
        sfxOpts.autoPan = false;
      } else if (Number.isFinite(ev.x) || o.node || o.target) {
        const spatialNode = o.node ?? o.target ?? null;
        const proxy = buildSpatialProxyTarget(ev, spatialNode, o.camera ?? null);
        const isDeferredTimeline = typeof timeline.bake === 'function';
        if (isDeferredTimeline) {
          sfxOpts.target = proxy;
        } else if (o.camera) {
          sfxOpts.pan = computeSpatialPan(proxy, o.camera, {
            width,
            height,
            t: eventTime,
            maxPan,
          });
        } else {
          sfxOpts.target = proxy;
        }
      }

      timeline.sfx(cue, eventTime, sfxOpts);
      let summaryPan = sfxOpts.pan;
      if (summaryPan === undefined && sfxOpts.target && o.camera) {
        summaryPan = computeSpatialPan(sfxOpts.target, o.camera, {
          width,
          height,
          t: eventTime,
          maxPan,
        });
      }
      emittedEvents.push({
        time: eventTime,
        type: ev.type,
        preset: cue.preset,
        volume: cue.volume,
        pitch: cue.pitch,
        pan: summaryPan,
        hasSpatialTarget: Boolean(sfxOpts.target),
      });
    }

    return {
      boundCount: emittedEvents.length,
      skippedCooldown,
      skippedFilter,
      events: emittedEvents,
    };
  }
}

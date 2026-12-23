/**
 * Deterministic Timeline & Motion-Coupled SFX Choreography Engine
 * Canonical integer-frame evaluation, dirty-flag bake(), frozen tween `from` baselines,
 * typed/CSS-color/discrete interpolation, unified chronological op ordering, and AudioEventGraph export.
 */

import { clamp, lerp, resolveEasing, describeEasing } from './easing.js';
import { deriveSeed } from './prng.js';
import { deepClone, isPlainObject, Node, quantizeTime } from './node.js';
import { LAYOUT } from './palette.js';
import { DEFAULT_MAX_AUTO_PAN, computeSpatialPan } from '../audio/spatial.js';
import { AmbientScore, validateAmbientScoreRecipe } from '../audio/ambient-score.js';
import { runChoreography } from './choreography.js';

const TIME_EPS = 1e-9;

function hasScaleAccessor(target) {
  if (!target || typeof target !== 'object') return false;
  if (target instanceof Node && !Object.hasOwn(target, 'scale')) return true;
  if (typeof target.scaleX === 'number' && typeof target.scaleY === 'number') {
    const desc = Object.getOwnPropertyDescriptor(target, 'scale')
      || Object.getOwnPropertyDescriptor(Object.getPrototypeOf(target) || {}, 'scale');
    return !!(desc && typeof desc.get === 'function' && typeof desc.set === 'function');
  }
  return false;
}

function cloneTweenPropValue(val) {
  if (val === null || val === undefined || typeof val !== 'object') return val;
  if (Array.isArray(val) || ArrayBuffer.isView(val) || isPlainObject(val) || isGradientVal(val) || val instanceof Date) {
    const cloned = deepClone(val);
    return cloned !== undefined ? cloned : val;
  }
  return val;
}

function normalizeTweenProps(target, props) {
  if (!props || typeof props !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(props)) {
    out[k] = cloneTweenPropValue(v);
  }
  if (Object.hasOwn(out, 'scale') && hasScaleAccessor(target)) {
    const s = out.scale;
    delete out.scale;
    if (!Object.hasOwn(out, 'scaleX')) out.scaleX = cloneTweenPropValue(s);
    if (!Object.hasOwn(out, 'scaleY')) out.scaleY = cloneTweenPropValue(s);
  }
  return out;
}

function parseCssColor(str) {
  if (typeof str !== 'string') return null;
  const s = str.trim();
  if (s.toLowerCase() === 'transparent') {
    return { r: 0, g: 0, b: 0, a: 0 };
  }
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
      if ([r, g, b, a].some(Number.isNaN)) return null;
      return { r, g, b, a };
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      if ([r, g, b, a].some(Number.isNaN)) return null;
      return { r, g, b, a };
    }
    return null;
  }
  const rgbMatch = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
  if (rgbMatch) {
    const r = clamp(Number(rgbMatch[1]), 0, 255);
    const g = clamp(Number(rgbMatch[2]), 0, 255);
    const b = clamp(Number(rgbMatch[3]), 0, 255);
    const a = rgbMatch[4] !== undefined ? clamp(Number(rgbMatch[4]), 0, 1) : 1;
    if ([r, g, b, a].some(Number.isNaN)) return null;
    return { r, g, b, a };
  }
  return null;
}

function formatCssColor({ r, g, b, a }) {
  const ri = Math.round(clamp(r, 0, 255));
  const gi = Math.round(clamp(g, 0, 255));
  const bi = Math.round(clamp(b, 0, 255));
  if (a >= 0.9999) {
    const hex = (n) => n.toString(16).padStart(2, '0');
    return `#${hex(ri)}${hex(gi)}${hex(bi)}`;
  }
  const alpha = Number(clamp(a, 0, 1).toFixed(4));
  return `rgba(${ri}, ${gi}, ${bi}, ${alpha})`;
}

function isGradientVal(val) {
  return Boolean(
    val
    && typeof val === 'object'
    && !Array.isArray(val)
    && (val.__fmGradient === 'linear' || val.__fmGradient === 'radial')
    && Array.isArray(val.stops)
    && val.stops.length >= 2,
  );
}

function sampleGradientStops(stops, offset) {
  if (!stops || stops.length === 0) return { r: 255, g: 255, b: 255, a: 1 };
  const u = clamp(offset, 0, 1);
  if (u <= stops[0].offset) {
    return parseCssColor(stops[0].color) ?? { r: 255, g: 255, b: 255, a: 1 };
  }
  const last = stops[stops.length - 1];
  if (u >= last.offset) {
    return parseCssColor(last.color) ?? { r: 255, g: 255, b: 255, a: 1 };
  }
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (u >= a.offset && u <= b.offset) {
      const span = b.offset - a.offset;
      const frac = span > 1e-12 ? clamp((u - a.offset) / span, 0, 1) : 0;
      const cA = parseCssColor(a.color) ?? { r: 255, g: 255, b: 255, a: 1 };
      const cB = parseCssColor(b.color) ?? { r: 255, g: 255, b: 255, a: 1 };
      return {
        r: lerp(cA.r, cB.r, frac),
        g: lerp(cA.g, cB.g, frac),
        b: lerp(cA.b, cB.b, frac),
        a: lerp(cA.a, cB.a, frac),
      };
    }
  }
  return parseCssColor(last.color) ?? { r: 255, g: 255, b: 255, a: 1 };
}

function promoteSolidColorToGradient(solidColor, template) {
  const stops = template.stops.map((s) => ({ offset: s.offset, color: solidColor }));
  if (template.__fmGradient === 'linear') {
    return {
      __fmGradient: 'linear',
      units: template.units ?? 'objectBoundingBox',
      x0: template.x0,
      y0: template.y0,
      x1: template.x1,
      y1: template.y1,
      stops,
    };
  }
  return {
    __fmGradient: 'radial',
    units: template.units ?? 'objectBoundingBox',
    x0: template.x0,
    y0: template.y0,
    r0: template.r0,
    x1: template.x1,
    y1: template.y1,
    r1: template.r1,
    stops,
  };
}

function interpolateGradient(startVal, endVal, rawP, eased) {
  if (rawP <= 0 && Math.abs(eased) <= 1e-12) {
    return typeof startVal === 'object' && startVal !== null ? deepClone(startVal) : startVal;
  }
  if (rawP >= 1 && Math.abs(eased - 1) <= 1e-12) {
    return typeof endVal === 'object' && endVal !== null ? deepClone(endVal) : endVal;
  }
  const gA = isGradientVal(startVal);
  const gB = isGradientVal(endVal);
  const a = gA ? startVal : (typeof startVal === 'string' && parseCssColor(startVal) ? promoteSolidColorToGradient(startVal, endVal) : null);
  const b = gB ? endVal : (typeof endVal === 'string' && parseCssColor(endVal) ? promoteSolidColorToGradient(endVal, startVal) : null);
  if (!a || !b || a.__fmGradient !== b.__fmGradient || (a.units ?? 'objectBoundingBox') !== (b.units ?? 'objectBoundingBox')) {
    const chosen = rawP >= 0.5 ? endVal : startVal;
    return typeof chosen === 'object' && chosen !== null ? deepClone(chosen) : chosen;
  }

  let stops;
  if (a.stops.length === b.stops.length) {
    stops = a.stops.map((sA, idx) => {
      const sB = b.stops[idx];
      const pA = parseCssColor(sA.color) ?? { r: 255, g: 255, b: 255, a: 1 };
      const pB = parseCssColor(sB.color) ?? { r: 255, g: 255, b: 255, a: 1 };
      const rawOff = lerp(sA.offset, sB.offset, eased);
      const off = Number.isFinite(rawOff) ? clamp(rawOff, 0, 1) : 0;
      return {
        offset: Object.is(off, -0) ? 0 : off,
        color: formatCssColor({
          r: lerp(pA.r, pB.r, eased),
          g: lerp(pA.g, pB.g, eased),
          b: lerp(pA.b, pB.b, eased),
          a: lerp(pA.a, pB.a, eased),
        }),
        _idx: idx,
      };
    });
    if (eased < 0 || eased > 1) {
      stops.sort((u, v) => (u.offset - v.offset) || (u._idx - v._idx));
    }
    stops = stops.map(({ offset, color }) => ({ offset, color }));
  } else {
    const offsets = [];
    for (const s of [...a.stops, ...b.stops]) {
      if (!offsets.some((u) => Math.abs(u - s.offset) < 1e-9)) {
        offsets.push(s.offset);
      }
    }
    offsets.sort((u, v) => u - v);
    stops = offsets.map((u) => {
      const pA = sampleGradientStops(a.stops, u);
      const pB = sampleGradientStops(b.stops, u);
      return {
        offset: Object.is(u, -0) ? 0 : clamp(u, 0, 1),
        color: formatCssColor({
          r: lerp(pA.r, pB.r, eased),
          g: lerp(pA.g, pB.g, eased),
          b: lerp(pA.b, pB.b, eased),
          a: lerp(pA.a, pB.a, eased),
        }),
      };
    });
  }

  const normZ = (n) => (Object.is(n, -0) ? 0 : n);
  if (a.__fmGradient === 'linear') {
    return {
      __fmGradient: 'linear',
      units: a.units ?? 'objectBoundingBox',
      x0: normZ(lerp(a.x0, b.x0, eased)),
      y0: normZ(lerp(a.y0, b.y0, eased)),
      x1: normZ(lerp(a.x1, b.x1, eased)),
      y1: normZ(lerp(a.y1, b.y1, eased)),
      stops,
    };
  }
  return {
    __fmGradient: 'radial',
    units: a.units ?? 'objectBoundingBox',
    x0: normZ(lerp(a.x0, b.x0, eased)),
    y0: normZ(lerp(a.y0, b.y0, eased)),
    r0: normZ(Math.max(0, lerp(a.r0, b.r0, eased))),
    x1: normZ(lerp(a.x1, b.x1, eased)),
    y1: normZ(lerp(a.y1, b.y1, eased)),
    r1: normZ(Math.max(1e-6, lerp(a.r1, b.r1, eased))),
    stops,
  };
}

function interpolateProp(startVal, endVal, rawP, eased) {
  if (typeof endVal === 'number' && typeof startVal === 'number') {
    return lerp(startVal, endVal, eased);
  }
  if (typeof endVal === 'string' && typeof startVal === 'string') {
    const c0 = parseCssColor(startVal);
    const c1 = parseCssColor(endVal);
    if (c0 && c1) {
      return formatCssColor({
        r: lerp(c0.r, c1.r, eased),
        g: lerp(c0.g, c1.g, eased),
        b: lerp(c0.b, c1.b, eased),
        a: lerp(c0.a, c1.a, eased),
      });
    }
  }
  if (isGradientVal(startVal) || isGradientVal(endVal)) {
    return interpolateGradient(startVal, endVal, rawP, eased);
  }
  const chosen = rawP >= 0.5 ? endVal : startVal;
  return cloneTweenPropValue(chosen);
}

function isDomLike(val) {
  if (!val || typeof val !== 'object') return false;
  if (typeof Element !== 'undefined' && val instanceof Element) return true;
  return typeof val.nodeType === 'number' && typeof val.nodeName === 'string';
}

function snapshotOwnProps(obj) {
  if (!obj || typeof obj !== 'object') return {};
  if (typeof obj._capturePropSnapshot === 'function') {
    const snap = obj._capturePropSnapshot();
    if (typeof obj.peek === 'function' && Object.hasOwn(obj, '_value') && !Object.hasOwn(snap, 'value')) {
      const val = obj._value;
      snap.value = typeof val === 'object' && val !== null ? deepClone(val) : val;
    }
    return snap;
  }
  const snap = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k.startsWith('_') || k === 'parent' || k === 'children' || k === 'meta') continue;
    if (k === 'value' && obj._valueSignal != null) continue;
    if (typeof v === 'function' || isDomLike(v)) continue;
    if (v === null || v === undefined || typeof v !== 'object') {
      snap[k] = v;
    } else {
      const cloned = deepClone(v);
      if (cloned !== undefined) {
        snap[k] = cloned;
      }
    }
  }
  if (typeof obj.peek === 'function' && Object.hasOwn(obj, '_value') && !Object.hasOwn(snap, 'value')) {
    const val = obj._value;
    snap.value = typeof val === 'object' && val !== null ? deepClone(val) : val;
  }
  return snap;
}

function propsEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!propsEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!Object.hasOwn(b, k) || !propsEqual(a[k], b[k])) return false;
  }
  return true;
}

function getActionTargets(op) {
  const out = [];
  if (op?.target && typeof op.target === 'object') {
    out.push(op.target);
  }
  if (Array.isArray(op?.meta?.targets)) {
    for (const t of op.meta.targets) {
      if (t && typeof t === 'object' && !out.includes(t)) {
        out.push(t);
      }
    }
  }
  return out;
}

function normalizeBeatMap(beats) {
  const map = new Map();
  if (!beats) return map;
  if (beats instanceof Map) {
    for (const [k, b] of beats.entries()) {
      if (!b) continue;
      const id = String(b.id ?? k).normalize('NFC');
      map.set(id, { ...b, id });
    }
    return map;
  }
  if (Array.isArray(beats)) {
    for (const b of beats) {
      if (!b || b.id == null) continue;
      const id = String(b.id).normalize('NFC');
      map.set(id, { ...b, id });
    }
    return map;
  }
  if (typeof beats === 'object') {
    for (const [k, b] of Object.entries(beats)) {
      if (!b) continue;
      const id = String(b.id ?? k).normalize('NFC');
      map.set(id, { ...b, id });
    }
  }
  return map;
}

function resolvePositiveVoiceDuration(primary, secondary) {
  const a = Number(primary);
  if (Number.isFinite(a) && a > 0) return a;
  const b = Number(secondary);
  if (Number.isFinite(b) && b > 0) return b;
  return 0;
}

/**
 * Validate voiceover tracks for track-to-track collisions and beat-slot overflows.
 */
export function validateVoiceoverSchedule(voiceTracks = [], beats = new Map(), opts = {}) {
  if (voiceTracks != null && (typeof voiceTracks === 'string' || (!Array.isArray(voiceTracks) && typeof voiceTracks[Symbol.iterator] !== 'function'))) {
    throw new TypeError('validateVoiceoverSchedule requires an iterable/array of voiceTracks');
  }
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const toleranceSec = safeOpts.toleranceSec ?? 0.05;
  if (typeof toleranceSec !== 'number' || !Number.isFinite(toleranceSec) || toleranceSec < 0) {
    throw new RangeError(`validateVoiceoverSchedule toleranceSec must be a finite number >= 0, got ${toleranceSec}`);
  }
  const strict = Boolean(safeOpts.strict ?? false);

  const beatMap = normalizeBeatMap(beats);
  const tracks = [];
  let idx = 0;
  for (const raw of (voiceTracks || [])) {
    if (!raw || typeof raw !== 'object') {
      idx++;
      continue;
    }
    const start = Number(raw.time ?? raw.start ?? 0);
    const durationSec = resolvePositiveVoiceDuration(raw.adapterResult?.durationSec, raw.durationSec);
    const safeStart = Number.isFinite(start) ? start : 0;
    const beatId = raw.beatId != null ? String(raw.beatId).normalize('NFC') : null;
    tracks.push({
      idx,
      start: safeStart,
      end: safeStart + durationSec,
      durationSec,
      beatId,
    });
    idx++;
  }

  tracks.sort((a, b) => (a.start - b.start) || (a.end - b.end) || (a.idx - b.idx));

  const overlaps = [];

  // 1. Beat-slot overflow check
  for (const tr of tracks) {
    if (tr.beatId != null && beatMap.has(tr.beatId)) {
      const beat = beatMap.get(tr.beatId);
      if (Number.isFinite(beat.end)) {
        const overflowSec = tr.end - beat.end;
        if (overflowSec > toleranceSec) {
          overlaps.push({
            type: 'beat-overflow',
            beatId: tr.beatId,
            start: tr.start,
            end: tr.end,
            limitEnd: beat.end,
            overflowSec: Number(overflowSec.toFixed(6)),
          });
        }
      }
    }
  }

  // 2. Track-to-track collision check
  if (tracks.length > 1) {
    let activeEndTrack = tracks[0];
    for (let i = 1; i < tracks.length; i++) {
      const curr = tracks[i];
      const overlapSec = activeEndTrack.end - curr.start;
      if (overlapSec > toleranceSec) {
        overlaps.push({
          type: 'track-overlap',
          beatId: activeEndTrack.beatId ?? `track_${activeEndTrack.idx}`,
          nextBeatId: curr.beatId ?? `track_${curr.idx}`,
          start: activeEndTrack.start,
          end: activeEndTrack.end,
          limitEnd: curr.start,
          overflowSec: Number(overlapSec.toFixed(6)),
        });
      }
      if (curr.end > activeEndTrack.end) {
        activeEndTrack = curr;
      }
    }
  }

  const result = {
    valid: overlaps.length === 0,
    overlaps,
  };

  if (strict && !result.valid) {
    const details = overlaps.map((ov) => (
      ov.type === 'beat-overflow'
        ? `beat-overflow [${ov.beatId}] (+${ov.overflowSec.toFixed(3)}s past ${ov.limitEnd.toFixed(3)}s)`
        : `track-overlap [${ov.beatId} -> ${ov.nextBeatId}] (+${ov.overflowSec.toFixed(3)}s)`
    )).join('; ');
    throw new RangeError(`Voiceover schedule overlap/overflow detected: ${details}`);
  }

  return result;
}

/**
 * Deterministically reflow beat windows and voiceTracks to eliminate voiceover overflows/overlaps
 * while leaving already-valid schedules untouched unless `forceReflow: true`.
 */
export function autoSlackVoiceoverSchedule(beats, voiceTracksOrResults, opts = {}) {
  if (beats == null || typeof beats !== 'object' || typeof beats === 'string') {
    throw new TypeError('autoSlackVoiceoverSchedule requires beats (Map, Array, or object)');
  }
  if (
    voiceTracksOrResults == null
    || typeof voiceTracksOrResults === 'string'
    || (!Array.isArray(voiceTracksOrResults) && typeof voiceTracksOrResults[Symbol.iterator] !== 'function')
  ) {
    throw new TypeError('autoSlackVoiceoverSchedule requires an iterable/array of voiceTracks');
  }

  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const gapSec = safeOpts.gapSec ?? 0.25;
  const toleranceSec = safeOpts.toleranceSec ?? 0.05;
  const minBeatDuration = safeOpts.minBeatDuration ?? 0.25;
  const maxHoldSec = safeOpts.maxHoldSec ?? 8.0;
  const forceReflow = Boolean(safeOpts.forceReflow ?? false);

  if (typeof gapSec !== 'number' || !Number.isFinite(gapSec) || gapSec < 0) {
    throw new RangeError(`autoSlackVoiceoverSchedule gapSec must be a finite number >= 0, got ${gapSec}`);
  }
  if (typeof toleranceSec !== 'number' || !Number.isFinite(toleranceSec) || toleranceSec < 0) {
    throw new RangeError(`autoSlackVoiceoverSchedule toleranceSec must be a finite number >= 0, got ${toleranceSec}`);
  }
  if (typeof minBeatDuration !== 'number' || !Number.isFinite(minBeatDuration) || minBeatDuration < 0) {
    throw new RangeError(`autoSlackVoiceoverSchedule minBeatDuration must be a finite number >= 0, got ${minBeatDuration}`);
  }
  if (typeof maxHoldSec !== 'number' || !Number.isFinite(maxHoldSec) || maxHoldSec <= 0) {
    throw new RangeError(`autoSlackVoiceoverSchedule maxHoldSec must be a finite number > 0, got ${maxHoldSec}`);
  }

  const beatMap = normalizeBeatMap(beats);
  const clonedBeats = [...beatMap.values()].map((b, idx) => {
    const start = Number.isFinite(Number(b.start)) ? Math.max(0, Number(b.start)) : 0;
    const rawEnd = Number.isFinite(Number(b.end)) ? Number(b.end) : start + Math.max(minBeatDuration, Number(b.duration ?? 0));
    const end = Math.max(start, rawEnd);
    return {
      ...deepClone(b),
      id: b.id,
      start,
      end,
      duration: Math.max(0.05, Number.isFinite(Number(b.duration)) ? Number(b.duration) : (end - start)),
      _idx: idx,
    };
  });
  clonedBeats.sort((a, b) => (a.start - b.start) || (a.end - b.end) || (a._idx - b._idx));

  const beatById = new Map(clonedBeats.map((b) => [b.id, b]));
  const rawTracks = Array.from(voiceTracksOrResults);
  const clonedTracks = rawTracks
    .map((raw, idx) => {
      if (!raw || typeof raw !== 'object') return null;
      const copy = deepClone(raw) ?? { ...raw };
      const rawTimeVal = raw.time != null ? raw.time : raw.start;
      const hasExplicitTime = rawTimeVal != null && rawTimeVal !== '' && Number.isFinite(Number(rawTimeVal));
      let beatId = raw.beatId != null ? String(raw.beatId).normalize('NFC') : null;
      if (beatId == null && !hasExplicitTime && idx < clonedBeats.length) {
        beatId = clonedBeats[idx].id;
      }
      const matchedBeat = beatId != null ? beatById.get(beatId) : null;
      const start = hasExplicitTime
        ? Math.max(0, Number(rawTimeVal))
        : (matchedBeat ? matchedBeat.start : 0);
      const durationSec = resolvePositiveVoiceDuration(raw.adapterResult?.durationSec, raw.durationSec);
      copy.time = start;
      copy.start = start;
      copy.durationSec = durationSec;
      if (beatId != null) copy.beatId = beatId;
      if (typeof copy.text === 'string') copy.text = copy.text.normalize('NFC');
      return {
        track: copy,
        origIdx: idx,
        hasExplicitTime,
        beatId,
        durationSec,
      };
    })
    .filter(Boolean);

  const outputTracks = clonedTracks.map((w) => w.track);
  const stripInternal = (b) => {
    const out = { ...b };
    delete out._idx;
    return out;
  };

  const initialValidation = validateVoiceoverSchedule(outputTracks, clonedBeats, {
    toleranceSec,
    strict: false,
  });

  if (initialValidation.valid && !forceReflow) {
    let totalDurationSec = 0;
    for (const b of clonedBeats) totalDurationSec = Math.max(totalDurationSec, b.end);
    for (const tr of outputTracks) totalDurationSec = Math.max(totalDurationSec, tr.time + tr.durationSec);
    return {
      reflowed: false,
      beats: clonedBeats.map(stripInternal),
      voiceTracks: outputTracks,
      shifts: [],
      warnings: [],
      totalDurationSec: Number(totalDurationSec.toFixed(6)),
    };
  }

  // Group tracks by beatId (or fallback to original containing beat if beatId omitted)
  const tracksByBeat = new Map();
  const unboundTracks = [];
  for (const w of clonedTracks) {
    let targetBeatId = w.beatId && beatById.has(w.beatId) ? w.beatId : null;
    if (!targetBeatId) {
      for (const b of clonedBeats) {
        if (w.track.time >= b.start - toleranceSec && w.track.time < b.end) {
          targetBeatId = b.id;
          break;
        }
      }
    }
    if (targetBeatId) {
      if (!tracksByBeat.has(targetBeatId)) tracksByBeat.set(targetBeatId, []);
      tracksByBeat.get(targetBeatId).push(w);
    } else {
      unboundTracks.push(w);
    }
  }

  const shifts = [];
  const warnings = [];
  let cursor = clonedBeats.length > 0 ? Math.max(0, clonedBeats[0].start) : 0;

  for (const b of clonedBeats) {
    const oldStart = b.start;
    const oldEnd = b.end;
    const explicitVisualDur = Math.max(minBeatDuration, oldEnd - oldStart);
    const newStart = Number(Math.max(oldStart, cursor).toFixed(6));

    const bound = (tracksByBeat.get(b.id) || []).slice().sort(
      (a, c) => (a.track.time - c.track.time) || (a.origIdx - c.origIdx)
    );
    let beatVoiceEnd = 0;
    for (const w of bound) {
      const origOffset = w.hasExplicitTime ? Math.max(0, w.track.time - oldStart) : 0;
      const relStart = Math.max(origOffset, beatVoiceEnd);
      const trTime = Number((newStart + relStart).toFixed(6));
      w.track.time = trTime;
      w.track.start = trTime;
      beatVoiceEnd = relStart + w.durationSec;
    }

    const voiceRequiredDur = beatVoiceEnd > 0 ? beatVoiceEnd + gapSec : 0;
    const requiredDur = Math.max(minBeatDuration, voiceRequiredDur, explicitVisualDur);
    const newEnd = Number((newStart + requiredDur).toFixed(6));

    b.start = newStart;
    b.end = newEnd;
    b.duration = Number(Math.max(0.05, newEnd - newStart).toFixed(6));

    if (Math.abs(newStart - oldStart) > 1e-6 || Math.abs(newEnd - oldEnd) > 1e-6) {
      shifts.push({
        beatId: b.id,
        oldStart,
        oldEnd,
        newStart,
        newEnd,
        deltaSec: Number((newStart - oldStart).toFixed(6)),
      });
    }

    if (!b.allowStaticHold && b.duration > maxHoldSec) {
      warnings.push(
        `Beat "${b.id}" duration ${b.duration.toFixed(2)}s exceeds maxHoldSec (${maxHoldSec.toFixed(2)}s) without allowStaticHold`
      );
    }

    cursor = newEnd;
  }

  // Ensure unbound tracks also do not collide sequentially
  unboundTracks.sort((a, b) => (a.track.time - b.track.time) || (a.origIdx - b.origIdx));
  let prevTrackEnd = 0;
  for (const w of clonedTracks.slice().sort((a, b) => (a.track.time - b.track.time) || (a.origIdx - b.origIdx))) {
    if (!w.beatId || !beatById.has(w.beatId)) {
      if (w.track.time < prevTrackEnd - 1e-6) {
        w.track.time = Number(prevTrackEnd.toFixed(6));
        w.track.start = w.track.time;
      }
    }
    prevTrackEnd = Math.max(prevTrackEnd, w.track.time + w.durationSec);
  }

  let totalDurationSec = 0;
  for (const b of clonedBeats) totalDurationSec = Math.max(totalDurationSec, b.end);
  for (const tr of outputTracks) totalDurationSec = Math.max(totalDurationSec, tr.time + tr.durationSec);

  return {
    reflowed: true,
    beats: clonedBeats.map(stripInternal),
    voiceTracks: outputTracks,
    shifts,
    warnings,
    totalDurationSec: Number(totalDurationSec.toFixed(6)),
  };
}

function normalizeSfx(sfx, startTime, duration, label = '', fallbackSeed = 1, spatialTarget = null) {
  if (!sfx) return null;
  if (typeof sfx === 'string') {
    return {
      preset: sfx,
      id: sfx,
      sampleId: undefined,
      time: Math.max(0, startTime),
      volume: 0.75,
      gain: 0.75,
      pitch: 1.0,
      pan: 0,
      _explicitPan: false,
      _resolvedPan: undefined,
      _spatialTarget: spatialTarget ?? null,
      _autoPan: true,
      _panAt: 'event',
      _tweenStart: startTime,
      _tweenDuration: duration,
      reverb: undefined,
      seed: fallbackSeed,
      duration,
      sfxDuration: undefined,
      label,
    };
  }
  const offset = sfx.at === 'end' ? duration : (sfx.offset ?? 0);
  const sampleId = sfx.sampleId ?? undefined;
  const preset = sfx.preset ?? (sampleId ? 'sample' : (sfx.id ?? 'click'));
  const volume = sfx.volume ?? sfx.gain ?? 0.75;
  const hasExplicitPan = sfx.pan !== undefined && sfx.pan !== null;
  const pan = hasExplicitPan ? clamp(Number.isFinite(sfx.pan) ? sfx.pan : 0, -1, 1) : 0;
  const resolvedTarget = sfx.target !== undefined ? sfx.target : spatialTarget;
  const autoPan = sfx.autoPan !== undefined ? Boolean(sfx.autoPan) : true;
  const panAt = sfx.panAt === 'mid' || sfx.panAt === 'end' ? sfx.panAt : 'event';
  const reverb = Number.isFinite(sfx.reverb) ? clamp(sfx.reverb, 0, 1) : undefined;
  const explicitSfxDuration = Number.isFinite(sfx.sfxDuration) && sfx.sfxDuration > 0
    ? sfx.sfxDuration
    : (Number.isFinite(sfx.duration) && sfx.duration > 0 ? sfx.duration : undefined);
  return {
    preset,
    id: sfx.id ?? preset,
    sampleId,
    time: Math.max(0, startTime + offset),
    volume,
    gain: volume,
    pitch: sfx.pitch ?? 1.0,
    pan,
    _explicitPan: hasExplicitPan,
    _resolvedPan: undefined,
    _spatialTarget: resolvedTarget ?? null,
    _autoPan: autoPan,
    _panAt: panAt,
    _tweenStart: startTime,
    _tweenDuration: duration,
    reverb,
    seed: sfx.seed ?? fallbackSeed,
    duration: sfx.duration ?? duration,
    sfxDuration: explicitSfxDuration,
    label: sfx.label || label,
  };
}

export class Timeline {
  constructor(opts = {}) {
    this.fps = opts.fps ?? 60;
    this.seed = opts.seed ?? 1337;
    this.width = opts.width ?? LAYOUT.width;
    this.height = opts.height ?? LAYOUT.height;
    if (!Number.isFinite(this.width) || this.width <= 0 || !Number.isFinite(this.height) || this.height <= 0) {
      throw new RangeError(`Timeline dimensions must be finite positive numbers, got ${this.width}x${this.height}`);
    }
    this.autoSpatialPan = opts.autoSpatialPan ?? true;
    const maxAutoPan = opts.maxAutoPan ?? DEFAULT_MAX_AUTO_PAN;
    if (typeof maxAutoPan !== 'number' || !Number.isFinite(maxAutoPan) || maxAutoPan <= 0 || maxAutoPan > 1) {
      throw new RangeError(`Timeline maxAutoPan must be in (0, 1], got ${maxAutoPan}`);
    }
    this.maxAutoPan = maxAutoPan;
    this.reverb = opts.reverb ?? null;

    this.cursor = 0;          // Current insertion playhead (seconds)
    this.tweens = [];         // Deterministic property interpolations
    this.actions = [];        // Continuous evaluator callbacks (fn(localProgress, t))
    this.sfxEvents = [];      // Motion-coupled SFX cue log
    this.beats = new Map();   // Named script beats: name -> { id, start, end, duration, text, chapter }
    this.chapters = [];       // YouTube / Studio chapter markers { title, time }
    this.markers = new Map(); // Named timeline markers: name -> { name, time, locked, source, metadata }
    this.voiceTracks = [];    // Voiceover audio cues
    this.bgmTracks = [];      // Background music tracks
    this.ambientScores = [];  // Procedural AmbientScore soundscape tracks
    this.durationOverride = opts.duration ?? null;

    this._rootNodes = new Set();
    this._cameras = new Set();
    this._targets = new Set();
    this._plainSnapshots = new Map();
    this._sfxTargets = new WeakMap();
    this._ops = [];
    this._opSeq = 0;
    this._sfxSeq = 0;
    this._baked = false;
    this._hasFpsStepOps = false;
    this._evalCount = 0;
    this._evaluatingTime = null;
    this._choreographies = [];
    this._choreoSeq = 0;
    this._activeChoreoId = null;
    this._activeChoreoOpSeq = 0;
    this._choreoEasingOverrides = new Map();
  }

  _tagChoreoOp(op) {
    if (this._activeChoreoId !== null && this._activeChoreoId !== undefined && op && typeof op === 'object') {
      const localIdx = this._activeChoreoOpSeq++;
      op._choreoId = this._activeChoreoId;
      op._choreoKey = `${this._activeChoreoId}:${localIdx}`;
    }
    return op;
  }

  setReverb(config) {
    this.reverb = config ?? null;
    this._baked = false;
    return this;
  }

  _bindSubtreeFootLockTargets(node, visited = new Set()) {
    if (!node || typeof node !== 'object' || visited.has(node)) return;
    visited.add(node);
    if (typeof node._resolveFootLockPin === 'function') {
      node._activeTimeline = this;
      if (node._footLockPinCache instanceof Map) {
        for (const [k, entry] of node._footLockPinCache.entries()) {
          if (!entry?.fromTimeline) {
            node._footLockPinCache.delete(k);
          }
        }
      }
    }
    if (Array.isArray(node.children)) {
      for (const ch of node.children) {
        this._bindSubtreeFootLockTargets(ch, visited);
      }
    }
  }

  registerRoot(node) {
    if (node) {
      this._rootNodes.add(node);
      this._bindSubtreeFootLockTargets(node);
      this._baked = false;
    }
    return this;
  }

  registerCamera(camera) {
    if (camera) {
      if (this._cameras.has(camera)) {
        this._cameras.delete(camera);
      }
      this._cameras.add(camera);
      this._baked = false;
    }
    return this;
  }

  unregisterCamera(camera) {
    if (camera && this._cameras.delete(camera)) {
      this._baked = false;
    }
    return this;
  }

  _bindTarget(target) {
    if (!target || typeof target !== 'object') return;
    this._targets.add(target);
    this._bindSubtreeFootLockTargets(target);
  }

  registerTarget(target) {
    if (target && typeof target === 'object') {
      this._bindTarget(target);
      this._baked = false;
    }
    return this;
  }

  /**
   * Load narration script beats (array or DirectorBrief `{ beats, chapters }`).
   * Normalizes text with `.normalize('NFC')` and resolves chapter IDs once per chapter.
   */
  loadBeats(beatsOrBrief = [], chaptersMeta = null) {
    const isBrief = beatsOrBrief && !Array.isArray(beatsOrBrief) && Array.isArray(beatsOrBrief.beats);
    const beatsArray = isBrief ? beatsOrBrief.beats : (Array.isArray(beatsOrBrief) ? beatsOrBrief : []);
    const resolvedChapters = chaptersMeta ?? (isBrief ? beatsOrBrief.chapters : null);

    const chapterById = new Map();
    if (Array.isArray(resolvedChapters)) {
      for (const ch of resolvedChapters) {
        if (!ch) continue;
        const chId = ch.id != null ? String(ch.id).normalize('NFC') : null;
        const title = String(ch.title ?? ch.id ?? '').normalize('NFC');
        const chTime = ch.startSec ?? ch.time ?? 0;
        if (chId) chapterById.set(chId, { title, time: chTime });
        if (title) this.addChapter(title, chTime);
      }
    } else if (resolvedChapters && typeof resolvedChapters === 'object') {
      const entries = resolvedChapters instanceof Map ? resolvedChapters.entries() : Object.entries(resolvedChapters);
      for (const [k, v] of entries) {
        const chKey = String(k).normalize('NFC');
        const title = String((typeof v === 'string' ? v : v?.title) ?? chKey).normalize('NFC');
        const chTime = typeof v === 'object' ? (v?.startSec ?? v?.time ?? 0) : 0;
        if (chKey) chapterById.set(chKey, { title, time: chTime });
        if (title) this.addChapter(title, chTime);
      }
    }

    const inlineSeen = new Set();
    for (const b of beatsArray) {
      if (!b || b.id == null) continue;
      const beatId = typeof b.id === 'string' ? b.id.normalize('NFC') : b.id;
      const text = String(b.narration ?? b.text ?? '').normalize('NFC');
      const chapter = b.chapter != null ? String(b.chapter).normalize('NFC') : null;
      this.beats.set(beatId, {
        id: beatId,
        start: b.start,
        end: b.end,
        duration: Math.max(0.05, b.end - b.start),
        text,
        chapter,
      });
      if (chapter && !chapterById.has(chapter) && !inlineSeen.has(chapter)) {
        inlineSeen.add(chapter);
        this.addChapter(chapter, b.start);
      }
    }
    return this;
  }

  addChapter(title, time = this.cursor) {
    const normTitle = String(title ?? '').normalize('NFC');
    if (!this.chapters.some((c) => c.title === normTitle && Math.abs(c.time - time) < 0.01)) {
      const ch = { title: normTitle, time };
      this._tagChoreoOp(ch);
      this.chapters.push(ch);
      this.chapters.sort((a, b) => a.time - b.time);
    }
    return this;
  }

  _normalizeMarkerName(name) {
    if (typeof name !== 'string') {
      throw new TypeError(`Marker name must be a non-empty string, got ${typeof name}`);
    }
    const norm = name.normalize('NFC').trim();
    if (norm.length === 0) {
      throw new TypeError('Marker name must be a non-empty string');
    }
    return norm;
  }

  addMarker(name, time = this.cursor, meta = {}) {
    const normName = this._normalizeMarkerName(name);
    if (typeof time !== 'number' || !Number.isFinite(time) || time < 0) {
      throw new RangeError(`Marker "${normName}" time must be a finite number >= 0, got ${time}`);
    }
    const m = meta && typeof meta === 'object' ? meta : {};
    const entry = {
      name: normName,
      time,
      locked: Boolean(m.locked),
      source: m.source ?? 'manual',
    };
    if (m.metadata !== undefined) {
      entry.metadata = deepClone(m.metadata);
    }
    this.markers.set(normName, entry);
    this._baked = false;
    return this;
  }

  updateMarker(name, newTime, opts = {}) {
    const normName = this._normalizeMarkerName(name);
    if (typeof newTime !== 'number' || !Number.isFinite(newTime) || newTime < 0) {
      throw new RangeError(`Marker "${normName}" time must be a finite number >= 0, got ${newTime}`);
    }
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const existing = this.markers.get(normName);
    if (!existing) {
      if (safeOpts.upsert === true) {
        this.addMarker(normName, newTime, {
          locked: safeOpts.locked,
          source: safeOpts.source,
          metadata: safeOpts.metadata,
        });
      } else {
        throw new RangeError(`Unknown marker "${normName}"`);
      }
    } else {
      const prevTime = existing.time;
      if (safeOpts.ripple === true) {
        const delta = newTime - prevTime;
        if (Math.abs(delta) > TIME_EPS) {
          this.shiftAfter(prevTime, delta, {
            excludeMarker: normName,
            recompile: false,
            extendDuration: safeOpts.extendDuration,
            shiftAudio: safeOpts.shiftAudio,
            stretchActiveBeat: safeOpts.stretchActiveBeat,
          });
        }
      }
      existing.time = newTime;
      if (safeOpts.locked !== undefined) existing.locked = Boolean(safeOpts.locked);
      if (safeOpts.source !== undefined) existing.source = safeOpts.source;
      if (safeOpts.metadata !== undefined) existing.metadata = deepClone(safeOpts.metadata);
    }

    if (this._choreographies.length > 0 && safeOpts.recompile !== false) {
      this.recompileChoreographies();
      if (safeOpts.ripple === true && this.durationOverride != null && safeOpts.extendDuration !== false) {
        this.durationOverride = Math.max(this.durationOverride, this._computeMaxEventEnd());
      }
    }
    this._baked = false;
    return this;
  }

  getMarker(name) {
    if (typeof name !== 'string') return undefined;
    const m = this.markers.get(name.normalize('NFC').trim());
    if (!m) return undefined;
    return m.metadata !== undefined
      ? { ...m, metadata: deepClone(m.metadata) }
      : { ...m };
  }

  hasMarker(name) {
    if (typeof name !== 'string') return false;
    return this.markers.has(name.normalize('NFC').trim());
  }

  removeMarker(name) {
    if (typeof name !== 'string') return false;
    const deleted = this.markers.delete(name.normalize('NFC').trim());
    if (deleted) this._baked = false;
    return deleted;
  }

  listMarkers() {
    return [...this.markers.values()]
      .map((m) => (m.metadata !== undefined ? { ...m, metadata: deepClone(m.metadata) } : { ...m }))
      .sort((a, b) => (a.time - b.time) || a.name.localeCompare(b.name, 'vi'));
  }

  atBeat(beatId, offset = 0) {
    const key = typeof beatId === 'string' ? beatId.normalize('NFC') : beatId;
    const b = this.beats.get(key);
    if (!b) throw new Error(`Unknown beat "${beatId}"`);
    this.cursor = Math.max(0, b.start + offset);
    return this;
  }

  beat(beatId) {
    const key = typeof beatId === 'string' ? beatId.normalize('NFC') : beatId;
    const b = this.beats.get(key);
    if (!b) throw new Error(`Unknown beat "${beatId}"`);
    return b;
  }

  at(timeSec) {
    this.cursor = Math.max(0, timeSec);
    return this;
  }

  wait(seconds) {
    this.cursor += Math.max(0, seconds);
    return this;
  }

  _pushSfx(sfxOrList, startTime, duration, label, spatialTarget = null, autoPan = true) {
    const sfxList = Array.isArray(sfxOrList) ? sfxOrList : [sfxOrList];
    const resolvedSpatialTarget = autoPan === false ? null : spatialTarget;
    for (const s of sfxList) {
      const seq = this._sfxSeq++;
      const seed = deriveSeed(this.seed, `sfx_${seq}`);
      const ev = normalizeSfx(s, startTime, duration, label, seed, resolvedSpatialTarget);
      if (ev) {
        const target = ev._spatialTarget;
        delete ev._spatialTarget;
        if (autoPan === false) {
          ev._autoPan = false;
        } else if (target && typeof target === 'object') {
          this._sfxTargets.set(ev, target);
          this._targets.add(target);
        }
        this._tagChoreoOp(ev);
        this.sfxEvents.push(ev);
      }
    }
  }

  sfx(cue, timeOrOpts = this.cursor, maybeOpts = {}) {
    let time = this.cursor;
    let opts = maybeOpts;
    if (typeof timeOrOpts === 'object' && timeOrOpts !== null) {
      opts = timeOrOpts;
      time = timeOrOpts.at ?? timeOrOpts.time ?? this.cursor;
    } else if (timeOrOpts !== undefined) {
      time = timeOrOpts;
    }
    const sfxOpts = opts && typeof opts === 'object' ? opts : {};
    const seq = this._sfxSeq++;
    const seed = deriveSeed(this.seed, `sfx_${seq}`);
    const spatialTarget = sfxOpts.autoPan === false ? null : (sfxOpts.target ?? null);
    const cueSpec = typeof cue === 'string'
      ? { ...sfxOpts, preset: cue, id: sfxOpts.id ?? cue }
      : (cue && typeof cue === 'object' ? { ...sfxOpts, ...cue } : cue);
    const ev = normalizeSfx(cueSpec, time, 0.25, 'explicit', seed, spatialTarget);
    if (ev) {
      const target = ev._spatialTarget;
      delete ev._spatialTarget;
      if (sfxOpts.autoPan === false) {
        ev._autoPan = false;
      } else if (target && typeof target === 'object') {
        this._sfxTargets.set(ev, target);
        this._targets.add(target);
      }
      if (sfxOpts.pan !== undefined && sfxOpts.pan !== null && !ev._explicitPan) {
        ev.pan = clamp(Number.isFinite(sfxOpts.pan) ? sfxOpts.pan : 0, -1, 1);
        ev._explicitPan = true;
      }
      this._tagChoreoOp(ev);
      this.sfxEvents.push(ev);
      this._baked = false;
    }
    return this;
  }

  addVoice(track) {
    const time = track.time ?? track.start ?? 0;
    const volume = track.volume ?? track.gain ?? 1.0;
    const audioPath = track.audioPath ?? track.adapterResult?.audioPath ?? track.src ?? undefined;
    const rawTimings = track.wordTimings ?? track.adapterResult?.wordTimings;
    const wordTimings = Array.isArray(rawTimings)
      ? rawTimings
          .filter((wt) => wt && typeof wt.word === 'string')
          .map((wt) => ({
            word: wt.word.normalize('NFC'),
            start: Number.isFinite(wt.start) ? wt.start : 0,
            end: Number.isFinite(wt.end) ? wt.end : (Number.isFinite(wt.start) ? wt.start : 0),
          }))
      : undefined;
    const beatId = track.beatId != null ? String(track.beatId).normalize('NFC') : undefined;
    const entry = {
      time,
      start: time,
      audioPath,
      src: audioPath,
      adapterResult: track.adapterResult ?? undefined,
      durationSec: resolvePositiveVoiceDuration(track.durationSec, track.adapterResult?.durationSec),
      volume,
      gain: volume,
      text: String(track.text ?? '').normalize('NFC'),
    };
    if (wordTimings !== undefined) entry.wordTimings = wordTimings;
    if (beatId !== undefined) entry.beatId = beatId;
    if (track.pcm !== undefined) entry.pcm = track.pcm;
    if (track.pitch !== undefined) entry.pitch = track.pitch;
    if (track.pan !== undefined) entry.pan = track.pan;
    if (track.reverb !== undefined) entry.reverb = track.reverb;
    this.voiceTracks.push(entry);
    this._baked = false;
    return this;
  }

  addBgm(track) {
    const time = track.time ?? track.start ?? 0;
    const volume = track.volume ?? track.gain ?? 0.14;
    const audioPath = track.audioPath ?? track.src ?? '';
    this.bgmTracks.push({
      time,
      start: time,
      end: track.end ?? null,
      audioPath,
      src: audioPath,
      volume,
      gain: volume,
      duckTo: track.duckTo ?? 0.28,
      loop: track.loop ?? true,
      durationSec: track.durationSec ?? null,
      fadeIn: track.fadeIn ?? 1.5,
      fadeOut: track.fadeOut ?? 2.0,
    });
    this._baked = false;
    return this;
  }

  addAmbientScore(scoreOrRecipe, opts = {}) {
    if (scoreOrRecipe == null) {
      throw new TypeError('Timeline.addAmbientScore requires an AmbientScore instance, recipe object, or preset string');
    }
    const safeOpts = opts && typeof opts === 'object' ? opts : {};

    let rawSpec = {};
    let baseRecipe = {};
    if (scoreOrRecipe instanceof AmbientScore) {
      rawSpec = scoreOrRecipe.toTrackSpec(safeOpts);
      baseRecipe = rawSpec.recipe;
    } else if (typeof scoreOrRecipe === 'string') {
      baseRecipe = { preset: scoreOrRecipe.trim(), ...(safeOpts.recipe || {}) };
      rawSpec = { ...safeOpts };
    } else if (typeof scoreOrRecipe === 'object' && !Array.isArray(scoreOrRecipe)) {
      rawSpec = { ...scoreOrRecipe, ...safeOpts };
      const innerRecipe = scoreOrRecipe.recipe && typeof scoreOrRecipe.recipe === 'object'
        ? scoreOrRecipe.recipe
        : scoreOrRecipe;
      baseRecipe = {
        ...innerRecipe,
        ...(safeOpts.recipe && typeof safeOpts.recipe === 'object' ? safeOpts.recipe : {}),
      };
      if (safeOpts.preset !== undefined) baseRecipe.preset = safeOpts.preset;
      if (safeOpts.seed !== undefined) baseRecipe.seed = safeOpts.seed;
      if (safeOpts.durationSec !== undefined) baseRecipe.durationSec = safeOpts.durationSec;
      if (safeOpts.bpm !== undefined) baseRecipe.bpm = safeOpts.bpm;
      if (safeOpts.rootHz !== undefined) baseRecipe.rootHz = safeOpts.rootHz;
      if (safeOpts.scale !== undefined) baseRecipe.scale = safeOpts.scale;
      if (safeOpts.tensionCurve !== undefined) baseRecipe.tensionCurve = safeOpts.tensionCurve;
      if (safeOpts.swells !== undefined) baseRecipe.swells = safeOpts.swells;
    } else {
      throw new TypeError(`Timeline.addAmbientScore invalid input type: ${typeof scoreOrRecipe}`);
    }

    if (baseRecipe.seed === undefined && rawSpec.seed === undefined) {
      baseRecipe.seed = deriveSeed(this.seed, `ambient_${this.ambientScores.length}`);
    } else if (baseRecipe.seed === undefined && rawSpec.seed !== undefined) {
      baseRecipe.seed = rawSpec.seed;
    }

    const validatedRecipe = validateAmbientScoreRecipe(baseRecipe, { requireDuration: false });

    const time = Number(rawSpec.time ?? rawSpec.start ?? 0);
    if (!Number.isFinite(time) || time < 0) {
      throw new RangeError(`Timeline.addAmbientScore time must be >= 0, got ${rawSpec.time ?? rawSpec.start}`);
    }
    const end = rawSpec.end ?? null;
    if (end !== null && (!Number.isFinite(Number(end)) || Number(end) <= time)) {
      throw new RangeError(`Timeline.addAmbientScore end (${end}) must be > time (${time})`);
    }
    const volume = Number(rawSpec.volume ?? rawSpec.gain ?? 0.16);
    if (!Number.isFinite(volume) || volume < 0) {
      throw new RangeError(`Timeline.addAmbientScore volume must be >= 0, got ${rawSpec.volume ?? rawSpec.gain}`);
    }
    const duckTo = Number(rawSpec.duckTo ?? 0.28);
    if (!Number.isFinite(duckTo) || duckTo < 0 || duckTo > 1) {
      throw new RangeError(`Timeline.addAmbientScore duckTo must be in [0, 1], got ${rawSpec.duckTo}`);
    }
    const fadeIn = rawSpec.fadeIn ?? 1.5;
    if (fadeIn !== Infinity && (!Number.isFinite(Number(fadeIn)) || Number(fadeIn) < 0)) {
      throw new RangeError(`Timeline.addAmbientScore fadeIn must be >= 0, got ${fadeIn}`);
    }
    const fadeOut = rawSpec.fadeOut ?? 2.0;
    if (fadeOut !== Infinity && (!Number.isFinite(Number(fadeOut)) || Number(fadeOut) < 0)) {
      throw new RangeError(`Timeline.addAmbientScore fadeOut must be >= 0, got ${fadeOut}`);
    }
    const reverb = Number(rawSpec.reverb ?? 0);
    if (!Number.isFinite(reverb) || reverb < 0 || reverb > 1) {
      throw new RangeError(`Timeline.addAmbientScore reverb must be in [0, 1], got ${rawSpec.reverb}`);
    }

    const entry = {
      time,
      start: time,
      end: end !== null ? Number(end) : null,
      durationSec: validatedRecipe.durationSec,
      preset: validatedRecipe.preset,
      recipe: validatedRecipe,
      volume,
      gain: volume,
      duckTo,
      fadeIn: fadeIn === Infinity ? Infinity : Number(fadeIn),
      fadeOut: fadeOut === Infinity ? Infinity : Number(fadeOut),
      reverb,
      loop: Boolean(rawSpec.loop ?? false),
      seed: validatedRecipe.seed,
    };
    if (rawSpec.pcm) {
      entry.pcm = rawSpec.pcm;
    }

    this.ambientScores.push(entry);
    this._baked = false;
    return this;
  }

  to(target, props, opts = {}) {
    if (!target || typeof target !== 'object') {
      throw new TypeError('Timeline.to requires a target object');
    }
    const duration = Math.max(0.0001, opts.duration ?? 0.65);
    const startTime = opts.at !== undefined ? opts.at : this.cursor;
    const easeFn = resolveEasing(opts.ease ?? 'power3.inOut');
    const rawEase = opts.ease === undefined ? 'power3.inOut' : (typeof opts.ease === 'string' ? opts.ease : null);
    const desc = describeEasing(easeFn, rawEase);
    const easeName = desc.kind === 'custom' && typeof opts.ease !== 'string' ? 'custom' : desc.name;

    this._bindTarget(target);
    const tw = {
      _kind: 'tween',
      _order: this._opSeq++,
      target,
      props: normalizeTweenProps(target, props),
      from: opts.from ? normalizeTweenProps(target, opts.from) : null,
      _resolvedFrom: null,
      start: startTime,
      end: startTime + duration,
      duration,
      easeFn,
      easeName,
      label: opts.label || target?.id || target?.name || 'tween',
    };
    this._tagChoreoOp(tw);
    if (tw._choreoKey != null && this._choreoEasingOverrides.has(tw._choreoKey)) {
      const ov = this._choreoEasingOverrides.get(tw._choreoKey);
      tw.easeFn = ov.easeFn;
      tw.easeName = ov.easeName;
    }
    this.tweens.push(tw);

    if (opts.sfx) {
      this._pushSfx(
        opts.sfx,
        startTime,
        duration,
        opts.label || target?.id || '',
        target,
        opts.autoPan !== false
      );
    }

    const shouldAdvance = opts.advance !== undefined ? opts.advance : opts.at === undefined;
    if (shouldAdvance) {
      this.cursor = Math.max(this.cursor, startTime + duration);
    }
    this._baked = false;
    return this;
  }

  set(target, props, opts = {}) {
    if (!target || typeof target !== 'object') {
      throw new TypeError('Timeline.set requires a target object');
    }
    const startTime = opts.at !== undefined ? opts.at : this.cursor;
    this._bindTarget(target);
    const tw = {
      _kind: 'tween',
      _order: this._opSeq++,
      target,
      props: normalizeTweenProps(target, props),
      from: null,
      _resolvedFrom: null,
      start: startTime,
      end: startTime,
      duration: 0,
      easeFn: () => 1,
      easeName: 'step',
      label: opts.label || target?.id || target?.name || 'set',
    };
    this._tagChoreoOp(tw);
    this.tweens.push(tw);

    if (opts.sfx) {
      this._pushSfx(
        opts.sfx,
        startTime,
        0.05,
        opts.label || '',
        target,
        opts.autoPan !== false
      );
    }
    this._baked = false;
    return this;
  }

  staggerTo(targets, propsOrFn, opts = {}) {
    const stagger = opts.stagger ?? 0.1;
    const baseStart = opts.at !== undefined ? opts.at : this.cursor;
    const duration = opts.duration ?? 0.55;
    const pitchStep = opts.sfxPitchStep ?? 0.04;

    targets.forEach((target, idx) => {
      const itemStart = baseStart + idx * stagger;
      const props = typeof propsOrFn === 'function' ? propsOrFn(target, idx) : propsOrFn;
      let sfx = opts.sfx;
      if (sfx) {
        const base = typeof sfx === 'string' ? { id: sfx } : { ...sfx };
        base.pitch = (base.pitch ?? 1.0) + idx * pitchStep;
        sfx = base;
      }
      this.to(target, props, {
        ...opts,
        at: itemStart,
        duration,
        sfx,
        advance: false,
      });
    });

    const totalEnd = baseStart + Math.max(0, targets.length - 1) * stagger + duration;
    if (opts.advance !== false && opts.at === undefined) {
      this.cursor = Math.max(this.cursor, totalEnd);
    }
    this._baked = false;
    return this;
  }

  /**
   * Trigger a damped camera impact shake + optional impact SFX (frame-rate independent 1 / fps).
   */
  impact(camera, opts = {}) {
    const startTime = opts.at !== undefined ? opts.at : this.cursor;
    const trauma = opts.trauma ?? 0.55;
    const decay = opts.duration ?? 0.42;
    this.set(camera, { shakeTrauma: trauma }, { at: startTime });
    this.to(camera, { shakeTrauma: 0 }, {
      at: startTime + 1 / this.fps,
      duration: decay,
      ease: 'expo.out',
      advance: false,
    });
    if (opts.sfx !== false) {
      this.sfx(opts.sfx || { preset: 'impact', volume: 0.72 }, startTime);
    }
    this._baked = false;
    return this;
  }

  /**
   * Register a deterministic continuous action callback: fn(progress01, globalTime)
   * Supports both `(fn, opts)` and `(start, duration, fn, opts)`.
   */
  action(startOrFn, durationOrOpts = {}, maybeFn, maybeOpts = {}) {
    let fn;
    let opts;
    let start;
    let duration;
    let hasExplicitStart;

    if (typeof startOrFn === 'number') {
      if (!Number.isFinite(startOrFn)) {
        throw new RangeError(`Timeline.action start must be finite, got ${startOrFn}`);
      }
      if (typeof durationOrOpts !== 'number' || !Number.isFinite(durationOrOpts)) {
        throw new TypeError('Timeline.action(start, duration, fn, opts) requires a finite duration');
      }
      if (typeof maybeFn !== 'function') {
        throw new TypeError('Timeline.action(start, duration, fn, opts) requires a function');
      }
      fn = maybeFn;
      opts = maybeOpts && typeof maybeOpts === 'object' ? maybeOpts : {};
      start = opts.at !== undefined ? opts.at : Math.max(0, startOrFn);
      duration = Math.max(0.0001, opts.duration ?? durationOrOpts);
      hasExplicitStart = true;
    } else if (typeof startOrFn === 'function') {
      fn = startOrFn;
      opts = durationOrOpts && typeof durationOrOpts === 'object' ? durationOrOpts : {};
      start = opts.at !== undefined ? opts.at : this.cursor;
      duration = Math.max(0.0001, opts.duration ?? 1);
      hasExplicitStart = opts.at !== undefined;
    } else {
      throw new TypeError('Timeline.action requires (fn, opts) or (start, duration, fn, opts)');
    }

    const easeFn = resolveEasing(opts.ease ?? 'linear');
    const actionTarget = opts.target && typeof opts.target === 'object' ? opts.target : null;
    if (actionTarget) {
      this._bindTarget(actionTarget);
    }
    let clonedMeta = opts?.meta ? deepClone(opts.meta) : undefined;
    if (clonedMeta && Array.isArray(opts.meta?.targets)) {
      clonedMeta.targets = opts.meta.targets.filter((t) => t && typeof t === 'object');
    }
    const act = {
      _kind: 'action',
      _order: this._opSeq++,
      fn,
      target: actionTarget,
      start,
      end: start + duration,
      duration,
      easeFn,
      persist: opts.persist ?? true,
      ...(typeof opts.label === 'string' ? { label: opts.label.normalize('NFC') } : {}),
      meta: clonedMeta,
    };
    this._tagChoreoOp(act);
    this.actions.push(act);
    if (opts.sfx) {
      this._pushSfx(
        opts.sfx,
        start,
        duration,
        opts.label || 'action',
        actionTarget,
        opts.autoPan !== false
      );
    }
    const shouldAdvance = opts.advance !== undefined ? opts.advance : !hasExplicitStart;
    if (shouldAdvance) {
      this.cursor = Math.max(this.cursor, start + duration);
    }
    this._baked = false;
    return this;
  }

  /**
   * Compute total video duration across tweens, actions, beats, SFX, voiceTracks, and finite bgmTracks.
   */
  getDuration() {
    if (this.durationOverride != null) return this.durationOverride;
    let maxT = this.cursor;
    for (const tw of this.tweens) maxT = Math.max(maxT, tw.end);
    for (const ac of this.actions) maxT = Math.max(maxT, ac.end);
    for (const b of this.beats.values()) maxT = Math.max(maxT, b.end);
    for (const ev of this.sfxEvents) {
      maxT = Math.max(maxT, ev.time + (ev.duration ?? 0));
    }
    for (const v of this.voiceTracks) {
      const dur = resolvePositiveVoiceDuration(v.adapterResult?.durationSec, v.durationSec);
      maxT = Math.max(maxT, v.time + dur);
    }
    for (const bgm of this.bgmTracks) {
      if (bgm.end != null && Number.isFinite(bgm.end)) {
        maxT = Math.max(maxT, bgm.end);
      } else if (!bgm.loop && Number.isFinite(bgm.durationSec)) {
        maxT = Math.max(maxT, bgm.time + bgm.durationSec);
      }
    }
    for (const sc of this.ambientScores) {
      if (sc.end != null && Number.isFinite(sc.end)) {
        maxT = Math.max(maxT, sc.end);
      } else if (!sc.loop && Number.isFinite(sc.durationSec)) {
        maxT = Math.max(maxT, sc.time + sc.durationSec);
      }
    }
    return Math.max(1, maxT);
  }

  _collectAllCameras() {
    const all = [];
    const seen = new Set();
    const addCam = (cam) => {
      if (!cam || typeof cam !== 'object' || seen.has(cam)) return;
      seen.add(cam);
      all.push(cam);
      if (cam.isMultiCamera === true && typeof cam.getViewports === 'function') {
        for (const vp of cam.getViewports()) {
          if (vp && vp.camera) addCam(vp.camera);
        }
      }
    };
    for (const cam of this._cameras) addCam(cam);
    for (const root of this._rootNodes) {
      if (root?._stage?.camera) addCam(root._stage.camera);
    }
    for (const target of this._targets) {
      if (
        target
        && typeof target === 'object'
        && (target.isMultiCamera === true || typeof target.getTransformMatrix === 'function')
      ) {
        addCam(target);
      }
    }
    return all;
  }

  _resetAllTargets(opts = {}) {
    const lazyCaptureCameras = opts?.lazyCaptureCameras ?? this._baked;
    const visited = new Set();
    for (const root of this._rootNodes) {
      if (!visited.has(root)) {
        visited.add(root);
        if (typeof root.resetToInitialState === 'function') root.resetToInitialState();
      }
    }
    for (const cam of this._collectAllCameras()) {
      if (!visited.has(cam)) {
        visited.add(cam);
        if (lazyCaptureCameras && typeof cam.captureInitialState === 'function') {
          const needsCapture = cam.isMultiCamera === true
            ? cam._initialViewports == null
            : cam._initialState == null;
          if (needsCapture) {
            cam.captureInitialState();
          }
        }
        if (typeof cam.resetToInitialState === 'function') cam.resetToInitialState();
      }
    }
    for (const target of this._targets) {
      if (visited.has(target)) continue;
      visited.add(target);
      if (typeof target.resetToInitialState === 'function') {
        target.resetToInitialState();
      } else if (this._plainSnapshots.has(target)) {
        const snap = this._plainSnapshots.get(target);
        for (const [k, v] of Object.entries(snap)) {
          target[k] = typeof v === 'object' && v !== null ? deepClone(v) : v;
        }
      }
    }
  }

  _computeMaxEventEnd() {
    let maxT = this.cursor;
    for (const tw of this.tweens) maxT = Math.max(maxT, tw.end);
    for (const ac of this.actions) maxT = Math.max(maxT, ac.end);
    for (const b of this.beats.values()) maxT = Math.max(maxT, b.end);
    for (const m of this.markers.values()) maxT = Math.max(maxT, m.time);
    for (const ch of this.chapters) maxT = Math.max(maxT, ch.time);
    for (const ev of this.sfxEvents) {
      maxT = Math.max(maxT, ev.time + (ev.duration ?? 0));
    }
    for (const v of this.voiceTracks) {
      const dur = resolvePositiveVoiceDuration(v.adapterResult?.durationSec, v.durationSec);
      maxT = Math.max(maxT, v.time + dur);
    }
    for (const bgm of this.bgmTracks) {
      if (bgm.end != null && Number.isFinite(bgm.end)) {
        maxT = Math.max(maxT, bgm.end);
      } else if (!bgm.loop && Number.isFinite(bgm.durationSec)) {
        maxT = Math.max(maxT, bgm.time + bgm.durationSec);
      }
    }
    for (const sc of this.ambientScores) {
      if (sc.end != null && Number.isFinite(sc.end)) {
        maxT = Math.max(maxT, sc.end);
      } else if (!sc.loop && Number.isFinite(sc.durationSec)) {
        maxT = Math.max(maxT, sc.time + sc.durationSec);
      }
    }
    return maxT;
  }

  /**
   * Shift unlocked markers, beats, audio tracks, and non-choreography ops at or after pivotTimeSec by deltaSec.
   */
  shiftAfter(pivotTimeSec, deltaSec, opts = {}) {
    if (typeof pivotTimeSec !== 'number' || !Number.isFinite(pivotTimeSec) || pivotTimeSec < 0) {
      throw new RangeError(`shiftAfter pivotTimeSec must be a finite number >= 0, got ${pivotTimeSec}`);
    }
    if (typeof deltaSec !== 'number' || !Number.isFinite(deltaSec)) {
      throw new RangeError(`shiftAfter deltaSec must be a finite number, got ${deltaSec}`);
    }
    if (pivotTimeSec + deltaSec < -TIME_EPS) {
      throw new RangeError('shiftAfter cannot shift events before t = 0');
    }

    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const eps = safeOpts.eps ?? TIME_EPS;
    const includeChoreoOps = safeOpts.includeChoreoOps ?? (this._choreographies.length === 0);
    const excludeMarker = typeof safeOpts.excludeMarker === 'string'
      ? safeOpts.excludeMarker.normalize('NFC').trim()
      : null;

    for (const tw of this.tweens) {
      if ((tw._choreoId == null || includeChoreoOps) && tw.start >= pivotTimeSec - eps) {
        tw.start = Math.max(0, tw.start + deltaSec);
        tw.end = Math.max(tw.start, tw.end + deltaSec);
      }
    }

    for (const ac of this.actions) {
      if ((ac._choreoId == null || includeChoreoOps) && ac.start >= pivotTimeSec - eps) {
        ac.start = Math.max(0, ac.start + deltaSec);
        ac.end = Math.max(ac.start, ac.end + deltaSec);
      }
    }

    for (const ev of this.sfxEvents) {
      if ((ev._choreoId == null || includeChoreoOps) && ev.time >= pivotTimeSec - eps) {
        ev.time = Math.max(0, ev.time + deltaSec);
        if (ev._tweenStart !== undefined && ev._tweenStart >= pivotTimeSec - eps) {
          ev._tweenStart = Math.max(0, ev._tweenStart + deltaSec);
        }
      }
    }

    for (const [key, marker] of this.markers.entries()) {
      if (key !== excludeMarker && !marker.locked && marker.time >= pivotTimeSec - eps) {
        marker.time = Math.max(0, marker.time + deltaSec);
      }
    }

    for (const beat of this.beats.values()) {
      if (beat.start >= pivotTimeSec - eps) {
        beat.start = Math.max(0, beat.start + deltaSec);
        beat.end = Math.max(beat.start, beat.end + deltaSec);
      } else if (safeOpts.stretchActiveBeat && beat.end > pivotTimeSec + eps) {
        beat.end = Math.max(beat.start + 0.05, beat.end + deltaSec);
        beat.duration = Math.max(0.05, beat.end - beat.start);
      }
    }

    for (const ch of this.chapters) {
      if ((ch._choreoId == null || includeChoreoOps) && ch.time >= pivotTimeSec - eps) {
        ch.time = Math.max(0, ch.time + deltaSec);
      }
    }
    this.chapters.sort((a, b) => a.time - b.time);

    if (safeOpts.shiftAudio !== false) {
      for (const tr of this.voiceTracks) {
        if (tr.time >= pivotTimeSec - eps) {
          tr.time = Math.max(0, tr.time + deltaSec);
          tr.start = tr.time;
        }
      }
      for (const tr of this.bgmTracks) {
        if (tr.time >= pivotTimeSec - eps) {
          tr.time = Math.max(0, tr.time + deltaSec);
          tr.start = tr.time;
          if (tr.end != null && Number.isFinite(tr.end)) {
            tr.end = Math.max(tr.time, tr.end + deltaSec);
          }
        } else if (tr.end != null && Number.isFinite(tr.end) && tr.end >= pivotTimeSec - eps) {
          tr.end = Math.max(tr.time, tr.end + deltaSec);
        }
      }
      for (const sc of this.ambientScores) {
        if (sc.time >= pivotTimeSec - eps) {
          sc.time = Math.max(0, sc.time + deltaSec);
          sc.start = sc.time;
          if (sc.end != null && Number.isFinite(sc.end)) {
            sc.end = Math.max(sc.time, sc.end + deltaSec);
          }
        } else if (sc.end != null && Number.isFinite(sc.end) && sc.end >= pivotTimeSec - eps) {
          sc.end = Math.max(sc.time, sc.end + deltaSec);
        }
      }
    }

    for (const entry of this._choreographies) {
      if (entry.startCursor >= pivotTimeSec - eps) {
        entry.startCursor = Math.max(0, entry.startCursor + deltaSec);
      }
    }

    if (this.cursor >= pivotTimeSec - eps) {
      this.cursor = Math.max(0, this.cursor + deltaSec);
    }

    if (this.durationOverride != null && safeOpts.extendDuration !== false) {
      this.durationOverride = Math.max(this.durationOverride, this._computeMaxEventEnd());
    }

    if (safeOpts.recompile === true && this._choreographies.length > 0) {
      this.recompileChoreographies();
      if (this.durationOverride != null && safeOpts.extendDuration !== false) {
        this.durationOverride = Math.max(this.durationOverride, this._computeMaxEventEnd());
      }
    }

    this._baked = false;
    return this;
  }

  _compileChoreoEntry(entry) {
    if (entry.compiled) return;
    const startAt = Math.max(0, entry.startCursor);
    const res = runChoreography(this, entry.generatorFn, {
      ...entry.opts,
      at: startAt,
      _choreoId: entry.id,
      advance: false,
    });
    entry.compiled = true;
    entry.endCursor = res.endTime;
    const shouldAdvance = entry.opts.advance !== undefined ? Boolean(entry.opts.advance) : entry.opts.at === undefined;
    if (shouldAdvance) {
      this.cursor = Math.max(this.cursor, entry.endCursor);
    }
  }

  _compileChoreographies() {
    for (const entry of this._choreographies) {
      if (!entry.compiled) {
        this._compileChoreoEntry(entry);
      }
    }
  }

  /**
   * Register and optionally compile a voice-locked generator choreography.
   */
  choreograph(generatorFn, opts = {}) {
    if (typeof generatorFn !== 'function') {
      throw new TypeError(`Timeline.choreograph requires a generator function, got ${generatorFn === null ? 'null' : typeof generatorFn}`);
    }
    const ctorName = generatorFn.constructor?.name;
    if (ctorName === 'AsyncFunction' || ctorName === 'AsyncGeneratorFunction') {
      throw new TypeError('Timeline.choreograph requires a synchronous generator function');
    }
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const entry = {
      id: this._choreoSeq++,
      generatorFn,
      opts: { ...safeOpts },
      startCursor: safeOpts.at !== undefined ? Math.max(0, safeOpts.at) : this.cursor,
      compiled: false,
      endCursor: null,
    };
    this._choreographies.push(entry);
    if (safeOpts.defer !== true) {
      this._compileChoreoEntry(entry);
    }
    this._baked = false;
    return this;
  }

  /**
   * Recompile all registered choreographies cleanly while preserving non-choreo ops and tween easing overrides.
   */
  recompileChoreographies() {
    let preLastAdvancingEnd = 0;
    for (const entry of this._choreographies) {
      const advances = entry.opts.advance !== undefined ? Boolean(entry.opts.advance) : entry.opts.at === undefined;
      if (advances && entry.endCursor != null) {
        preLastAdvancingEnd = Math.max(preLastAdvancingEnd, entry.endCursor);
      }
    }

    this.tweens = this.tweens.filter((op) => op._choreoId == null);
    this.actions = this.actions.filter((op) => op._choreoId == null);
    this.sfxEvents = this.sfxEvents.filter((ev) => ev._choreoId == null);
    this.chapters = this.chapters.filter((ch) => ch._choreoId == null);

    let nonChoreoMaxEnd = 0;
    for (const tw of this.tweens) nonChoreoMaxEnd = Math.max(nonChoreoMaxEnd, tw.end);
    for (const ac of this.actions) nonChoreoMaxEnd = Math.max(nonChoreoMaxEnd, ac.end);

    const preCursor = this.cursor;
    let newAdvancingEnd = 0;
    for (const entry of this._choreographies) {
      entry.compiled = false;
      this.cursor = entry.startCursor;
      this._compileChoreoEntry(entry);
      const advances = entry.opts.advance !== undefined ? Boolean(entry.opts.advance) : entry.opts.at === undefined;
      if (advances && entry.endCursor != null) {
        newAdvancingEnd = Math.max(newAdvancingEnd, entry.endCursor);
      }
    }

    if (preCursor <= preLastAdvancingEnd + TIME_EPS) {
      this.cursor = Math.max(nonChoreoMaxEnd, newAdvancingEnd);
    } else {
      this.cursor = Math.max(preCursor, newAdvancingEnd);
    }
    this._baked = false;
    return this;
  }

  /**
   * Update the easing curve on an existing tween by _choreoKey, _order, or index,
   * persisting choreography overrides across recompileChoreographies().
   */
  setTweenEasing(orderOrKeyOrIndex, easeSpecOrStr) {
    const easeFn = resolveEasing(easeSpecOrStr);
    const rawEase = typeof easeSpecOrStr === 'string' ? easeSpecOrStr : null;
    const easeSpec = describeEasing(easeFn, rawEase);
    const easeName = easeSpec.kind === 'custom' && typeof easeSpecOrStr !== 'string' ? 'custom' : easeSpec.name;

    let tw = null;
    if (typeof orderOrKeyOrIndex === 'string') {
      tw = this.tweens.find((t) => t._choreoKey === orderOrKeyOrIndex) ?? null;
    } else if (typeof orderOrKeyOrIndex === 'number' && Number.isInteger(orderOrKeyOrIndex)) {
      tw = this.tweens.find((t) => t._order === orderOrKeyOrIndex)
        ?? (orderOrKeyOrIndex >= 0 && orderOrKeyOrIndex < this.tweens.length ? this.tweens[orderOrKeyOrIndex] : null);
    } else {
      throw new TypeError(`setTweenEasing expects a string choreoKey or integer order/index, got ${typeof orderOrKeyOrIndex}`);
    }

    if (!tw) {
      throw new RangeError(`Unknown tween "${String(orderOrKeyOrIndex)}"`);
    }

    tw.easeFn = easeFn;
    tw.easeName = easeName;
    if (tw._choreoKey != null) {
      this._choreoEasingOverrides.set(tw._choreoKey, { easeFn, easeName, easeSpec });
    }
    this._baked = false;
    return this;
  }

  /**
   * Export deterministic markers, beats, chapters, and tween easings as JSON-serializable timings patch.
   */
  exportTimings() {
    return {
      version: 1,
      fps: this.fps,
      markers: this.listMarkers(),
      beats: [...this.beats.values()].map((b) => {
        const out = {
          id: b.id,
          start: b.start,
          end: b.end,
          duration: b.duration,
          text: b.text,
          chapter: b.chapter,
        };
        if (typeof b.label === 'string') out.label = b.label;
        if (b.ease !== undefined && b.ease !== null) out.ease = b.ease;
        return out;
      }),
      chapters: this.chapters.map((ch) => {
        const out = {
          title: ch.title,
          time: ch.time,
        };
        if (typeof ch.id === 'string') out.id = ch.id;
        if (Number.isFinite(ch.duration)) out.duration = ch.duration;
        if (Number.isFinite(ch.end)) out.end = ch.end;
        return out;
      }),
      tweens: this.tweens.map((tw) => ({
        order: tw._order,
        choreoKey: tw._choreoKey ?? null,
        label: tw.label,
        start: tw.start,
        end: tw.end,
        easeName: tw.easeName,
        easeSpec: describeEasing(tw.easeFn, tw.easeName),
      })),
      voiceTracks: this.voiceTracks.map((v, index) => {
        const out = {
          index,
          time: Number.isFinite(v.time) ? v.time : 0,
          durationSec: Number.isFinite(v.durationSec) ? v.durationSec : 0,
        };
        if (v.beatId != null) out.beatId = v.beatId;
        if (v.audioPath !== undefined) out.audioPath = v.audioPath;
        if (Number.isFinite(v.volume)) out.volume = v.volume;
        if (v.text) out.text = v.text;
        return out;
      }),
    };
  }

  /**
   * Deterministically apply a timings patch (fps, markers, beats, chapters, tween easings, voiceTracks),
   * including full add/rename/edit/delete CRUD for markers, beats, and chapters, then recompile & bake.
   */
  loadTimings(patch) {
    if (!patch || typeof patch !== 'object') {
      throw new TypeError('Timeline.loadTimings requires a timings patch object');
    }

    const MAX_TIMING_DELETE_IDS = 500;
    const nextFps = patch.fps !== undefined ? patch.fps : this.fps;
    if (patch.fps !== undefined) {
      if (typeof patch.fps !== 'number' || !Number.isFinite(patch.fps) || patch.fps <= 0) {
        throw new RangeError(`Timeline.loadTimings fps must be a positive finite number, got ${patch.fps}`);
      }
    }

    if (patch.voiceTracks !== undefined) {
      if (!Array.isArray(patch.voiceTracks)) {
        throw new TypeError('Timeline.loadTimings voiceTracks must be an array');
      }
      for (let i = 0; i < patch.voiceTracks.length; i++) {
        const vt = patch.voiceTracks[i];
        if (!vt || typeof vt !== 'object' || Array.isArray(vt)) {
          throw new TypeError(`Timeline.loadTimings voiceTracks[${i}] must be an object`);
        }
        if (vt.time !== undefined && (typeof vt.time !== 'number' || !Number.isFinite(vt.time) || vt.time < 0)) {
          throw new RangeError(`Timeline.loadTimings voiceTracks[${i}].time must be a finite number >= 0, got ${vt.time}`);
        }
        if (vt.start !== undefined && (typeof vt.start !== 'number' || !Number.isFinite(vt.start) || vt.start < 0)) {
          throw new RangeError(`Timeline.loadTimings voiceTracks[${i}].start must be a finite number >= 0, got ${vt.start}`);
        }
        if (vt.durationSec !== undefined && (typeof vt.durationSec !== 'number' || !Number.isFinite(vt.durationSec) || vt.durationSec < 0)) {
          throw new RangeError(`Timeline.loadTimings voiceTracks[${i}].durationSec must be a finite number >= 0, got ${vt.durationSec}`);
        }
        if (vt.volume !== undefined && (typeof vt.volume !== 'number' || !Number.isFinite(vt.volume) || vt.volume < 0)) {
          throw new RangeError(`Timeline.loadTimings voiceTracks[${i}].volume must be a finite number >= 0, got ${vt.volume}`);
        }
      }
    }

    for (const delKey of ['deletedMarkers', 'deletedBeats', 'deletedChapters']) {
      if (patch[delKey] !== undefined) {
        if (!Array.isArray(patch[delKey])) {
          throw new TypeError(`Timeline.loadTimings ${delKey} must be an array`);
        }
        if (patch[delKey].length > MAX_TIMING_DELETE_IDS) {
          throw new RangeError(`Timeline.loadTimings ${delKey} exceeds maximum of ${MAX_TIMING_DELETE_IDS} entries`);
        }
      }
    }

    const resolveTimeVal = (timeVal, frameVal, fallback = undefined) => {
      if (Number.isFinite(timeVal)) return Math.max(0, timeVal);
      if (Number.isFinite(frameVal)) return Math.max(0, frameVal / nextFps);
      return fallback;
    };

    const isValidTimingId = (v) => (
      (typeof v === 'string' && v.trim().length > 0)
      || (typeof v === 'number' && Number.isFinite(v))
    );

    // --- Atomic Pre-Validation Pass (zero mutation to `this` until ALL entries pass) ---
    if (Array.isArray(patch.markers)) {
      for (const m of patch.markers) {
        if (!m || typeof m !== 'object') {
          throw new TypeError('Timeline.loadTimings marker entry must be an object');
        }
        const rawTime = m.time ?? m.timeSec;
        if (rawTime !== undefined && (typeof rawTime !== 'number' || !Number.isFinite(rawTime) || rawTime < 0)) {
          throw new RangeError(`Timeline.loadTimings marker time must be a finite number >= 0, got ${rawTime}`);
        }
        if (m.frame !== undefined && (typeof m.frame !== 'number' || !Number.isFinite(m.frame) || m.frame < 0)) {
          throw new RangeError(`Timeline.loadTimings marker frame must be a finite number >= 0, got ${m.frame}`);
        }
      }
    } else if (patch.markers !== undefined && patch.markers !== null && typeof patch.markers === 'object') {
      for (const [name, val] of Object.entries(patch.markers)) {
        if (!name.trim()) continue;
        const isObj = val && typeof val === 'object';
        const rawTime = typeof val === 'number' ? val : (isObj ? (val.time ?? val.timeSec) : undefined);
        const rawFrame = isObj ? val.frame : undefined;
        if (rawTime !== undefined && (typeof rawTime !== 'number' || !Number.isFinite(rawTime) || rawTime < 0)) {
          throw new RangeError(`Timeline.loadTimings marker "${name}" time must be a finite number >= 0, got ${rawTime}`);
        }
        if (rawFrame !== undefined && (typeof rawFrame !== 'number' || !Number.isFinite(rawFrame) || rawFrame < 0)) {
          throw new RangeError(`Timeline.loadTimings marker "${name}" frame must be a finite number >= 0, got ${rawFrame}`);
        }
      }
    }

    const validatedBeats = [];
    if (Array.isArray(patch.beats)) {
      const simBeats = new Map();
      if (patch.replaceBeats !== true) {
        for (const [k, v] of this.beats.entries()) {
          simBeats.set(k, v);
        }
      }
      if (Array.isArray(patch.deletedBeats)) {
        for (const delId of patch.deletedBeats) {
          if (delId == null) continue;
          const normDel = typeof delId === 'string' ? delId.normalize('NFC').trim() : delId;
          simBeats.delete(normDel);
        }
      }
      for (let i = 0; i < patch.beats.length; i++) {
        const pb = patch.beats[i];
        if (!pb || typeof pb !== 'object') {
          throw new TypeError(`Timeline.loadTimings beats[${i}] must be an object`);
        }
        const rawId = pb.id !== undefined && pb.id !== null
          ? pb.id
          : (typeof pb.name === 'string' && pb.name.trim() ? pb.name : null);
        if (rawId === null) {
          throw new TypeError(`Timeline.loadTimings beats[${i}] requires a string or finite numeric id`);
        }
        if (!isValidTimingId(rawId)) {
          throw new TypeError(`Timeline.loadTimings beats[${i}].id must be a non-empty string or finite number`);
        }
        const key = typeof rawId === 'string' ? rawId.normalize('NFC').trim() : rawId;
        const prevKey = typeof pb.previousId === 'string' && pb.previousId.trim()
          ? pb.previousId.normalize('NFC').trim()
          : null;

        let validatedEase = undefined;
        if (pb.ease !== undefined && pb.ease !== null) {
          resolveEasing(pb.ease);
          validatedEase = typeof pb.ease === 'string' ? pb.ease.normalize('NFC').trim() : deepClone(pb.ease);
        }

        const existingPrev = prevKey && prevKey !== key ? simBeats.get(prevKey) : null;
        const existing = simBeats.get(key) ?? existingPrev;

        const rawStart = pb.start ?? pb.startSec;
        if (rawStart !== undefined && (typeof rawStart !== 'number' || !Number.isFinite(rawStart) || rawStart < 0)) {
          throw new RangeError(`Timeline.loadTimings beat "${key}" start must be a finite number >= 0, got ${rawStart}`);
        }
        if (pb.startFrame !== undefined && (typeof pb.startFrame !== 'number' || !Number.isFinite(pb.startFrame) || pb.startFrame < 0)) {
          throw new RangeError(`Timeline.loadTimings beat "${key}" startFrame must be a finite number >= 0, got ${pb.startFrame}`);
        }
        const nextStart = resolveTimeVal(rawStart, pb.startFrame, existing?.start ?? 0);

        const rawEnd = pb.end !== undefined ? pb.end : pb.endSec;
        const rawDur = pb.duration !== undefined ? pb.duration : pb.durationSec;
        if (rawEnd !== undefined && (typeof rawEnd !== 'number' || !Number.isFinite(rawEnd) || rawEnd < 0)) {
          throw new RangeError(`Timeline.loadTimings beat "${key}" end must be a finite number >= 0, got ${rawEnd}`);
        }
        if (rawDur !== undefined && (typeof rawDur !== 'number' || !Number.isFinite(rawDur) || rawDur <= 0)) {
          throw new RangeError(`Timeline.loadTimings beat "${key}" duration must be > 0, got ${rawDur}`);
        }

        let nextEnd;
        if (rawEnd !== undefined) {
          if (rawEnd <= nextStart) {
            throw new RangeError(`Timeline.loadTimings beat "${key}" end (${rawEnd}) must be > start (${nextStart})`);
          }
          nextEnd = rawEnd;
        } else if (rawDur !== undefined) {
          nextEnd = nextStart + rawDur;
        } else if (existing) {
          const prevDur = Number.isFinite(existing.end - existing.start) && (existing.end - existing.start) > 0
            ? (existing.end - existing.start)
            : (Number.isFinite(existing.duration) && existing.duration > 0 ? existing.duration : 1.0);
          nextEnd = nextStart + prevDur;
        } else {
          nextEnd = nextStart + 1.0;
        }
        const nextDuration = nextEnd - nextStart;

        const simRecord = existing ? { ...existing } : {
          id: key,
          start: nextStart,
          end: nextEnd,
          duration: nextDuration,
          text: '',
          chapter: null,
        };
        simRecord.id = key;
        simRecord.start = nextStart;
        simRecord.end = nextEnd;
        simRecord.duration = nextDuration;
        if (typeof pb.text === 'string') simRecord.text = pb.text.normalize('NFC');
        else if (typeof pb.narration === 'string') simRecord.text = pb.narration.normalize('NFC');
        if (typeof pb.label === 'string') simRecord.label = pb.label.normalize('NFC');
        else if (typeof pb.name === 'string' && pb.id != null) simRecord.label = pb.name.normalize('NFC');
        if (pb.chapter !== undefined) {
          simRecord.chapter = pb.chapter != null ? String(pb.chapter).normalize('NFC') : null;
        }
        if (validatedEase !== undefined) {
          simRecord.ease = validatedEase;
        } else if (pb.ease === null) {
          delete simRecord.ease;
        }
        if (existingPrev) simBeats.delete(prevKey);
        simBeats.set(key, simRecord);
        validatedBeats.push({ key, prevKey, hasPrev: Boolean(existingPrev), record: simRecord });
      }
    }

    const validatedChapters = [];
    if (Array.isArray(patch.chapters)) {
      const simChapters = patch.replaceChapters === true ? [] : this.chapters.map((c) => ({ ...c }));
      if (Array.isArray(patch.deletedChapters) && patch.deletedChapters.length > 0) {
        const delSet = new Set(
          patch.deletedChapters
            .filter((d) => typeof d === 'string' && d.trim())
            .map((d) => d.normalize('NFC').trim()),
        );
        for (let i = simChapters.length - 1; i >= 0; i--) {
          const c = simChapters[i];
          if (delSet.has(c.title) || (c.id && delSet.has(c.id))) {
            simChapters.splice(i, 1);
          }
        }
      }
      for (let i = 0; i < patch.chapters.length; i++) {
        const pc = patch.chapters[i];
        if (!pc || typeof pc !== 'object') {
          throw new TypeError(`Timeline.loadTimings chapters[${i}] must be an object`);
        }
        const rawTitle = typeof pc.title === 'string' && pc.title.trim()
          ? pc.title
          : (typeof pc.label === 'string' && pc.label.trim() ? pc.label : null);
        if (!rawTitle) continue;
        const normTitle = rawTitle.normalize('NFC').trim();
        const prevTitle = typeof pc.previousTitle === 'string' && pc.previousTitle.trim()
          ? pc.previousTitle.normalize('NFC').trim()
          : null;
        const normId = typeof pc.id === 'string' && pc.id.trim()
          ? pc.id.normalize('NFC').trim()
          : null;

        const matchSim = (targetTitle) => (
          simChapters.find((c) => c.title === targetTitle && c._choreoId == null)
          ?? simChapters.find((c) => c.title === targetTitle)
        );
        const existing = (normId ? simChapters.find((c) => c.id === normId) : null)
          ?? (prevTitle ? matchSim(prevTitle) : null)
          ?? matchSim(normTitle);

        const rawTime = pc.time ?? pc.startSec;
        if (rawTime !== undefined && (typeof rawTime !== 'number' || !Number.isFinite(rawTime) || rawTime < 0)) {
          throw new RangeError(`Timeline.loadTimings chapter "${normTitle}" start must be a finite number >= 0, got ${rawTime}`);
        }
        if (pc.startFrame !== undefined && (typeof pc.startFrame !== 'number' || !Number.isFinite(pc.startFrame) || pc.startFrame < 0)) {
          throw new RangeError(`Timeline.loadTimings chapter "${normTitle}" startFrame must be a finite number >= 0, got ${pc.startFrame}`);
        }
        const nextTime = resolveTimeVal(rawTime, pc.startFrame, existing?.time);
        if (!Number.isFinite(nextTime)) continue;

        const rawEnd = pc.end !== undefined ? pc.end : pc.endSec;
        const rawDur = pc.duration !== undefined ? pc.duration : pc.durationSec;
        if (rawEnd !== undefined && (typeof rawEnd !== 'number' || !Number.isFinite(rawEnd) || rawEnd < 0)) {
          throw new RangeError(`Timeline.loadTimings chapter "${normTitle}" end must be a finite number >= 0, got ${rawEnd}`);
        }
        if (rawDur !== undefined && (typeof rawDur !== 'number' || !Number.isFinite(rawDur) || rawDur <= 0)) {
          throw new RangeError(`Timeline.loadTimings chapter "${normTitle}" duration must be > 0, got ${rawDur}`);
        }

        let nextEnd = rawEnd;
        let nextDur = rawDur;
        if (rawEnd !== undefined) {
          if (rawEnd <= nextTime) {
            throw new RangeError(`Timeline.loadTimings chapter "${normTitle}" end (${rawEnd}) must be > start (${nextTime})`);
          }
          nextDur = rawEnd - nextTime;
        } else if (rawDur !== undefined) {
          nextEnd = nextTime + rawDur;
        }
        validatedChapters.push({ normTitle, prevTitle, normId, nextTime, nextEnd, nextDur });
      }
    }

    const validatedTweens = [];
    if (Array.isArray(patch.tweens)) {
      for (const pt of patch.tweens) {
        if (!pt) continue;
        const easeInput = pt.easeSpec && pt.easeSpec.kind !== 'custom'
          ? pt.easeSpec
          : (pt.easeName && pt.easeName !== 'custom' && pt.easeName !== 'step' ? pt.easeName : null);
        if (!easeInput) continue;
        const easeFn = resolveEasing(easeInput);
        const rawEase = typeof easeInput === 'string' ? easeInput : null;
        const easeSpec = describeEasing(easeFn, rawEase);
        const easeName = easeSpec.kind === 'custom' && typeof easeInput !== 'string' ? 'custom' : easeSpec.name;
        validatedTweens.push({ pt, easeFn, easeSpec, easeName });
      }
    }

    // --- Commit Phase (all validations passed) ---
    this.fps = nextFps;

    // --- Markers CRUD (replace / delete / rename / upsert) ---
    if (patch.replaceMarkers === true) {
      this.markers.clear();
    }
    if (Array.isArray(patch.deletedMarkers)) {
      for (const delName of patch.deletedMarkers) {
        if (typeof delName !== 'string') continue;
        const normDel = delName.normalize('NFC').trim();
        if (normDel) this.markers.delete(normDel);
      }
    }
    if (Array.isArray(patch.markers)) {
      for (const m of patch.markers) {
        if (!m || typeof m !== 'object') continue;
        const rawName = typeof m.name === 'string' && m.name.trim()
          ? m.name
          : (typeof m.label === 'string' && m.label.trim() ? m.label : null);
        if (!rawName) continue;
        const normName = rawName.normalize('NFC').trim();
        const prevName = typeof m.previousName === 'string' && m.previousName.trim()
          ? m.previousName.normalize('NFC').trim()
          : null;
        const existingPrev = prevName && prevName !== normName ? this.markers.get(prevName) : null;
        if (existingPrev) {
          this.markers.delete(prevName);
        }
        const t = resolveTimeVal(m.time ?? m.timeSec, m.frame, existingPrev?.time ?? this.markers.get(normName)?.time);
        if (!Number.isFinite(t)) continue;
        this.updateMarker(normName, t, {
          upsert: true,
          ripple: false,
          recompile: false,
          locked: m.locked !== undefined ? m.locked : existingPrev?.locked,
          source: m.source !== undefined ? m.source : existingPrev?.source,
          metadata: m.metadata !== undefined ? m.metadata : existingPrev?.metadata,
        });
        const entry = this.markers.get(normName);
        if (entry) {
          if (typeof m.color === 'string') entry.color = m.color.normalize('NFC').trim();
          else if (m.color === null) delete entry.color;
          else if (existingPrev?.color && entry.color === undefined) entry.color = existingPrev.color;
          if (typeof m.note === 'string') entry.note = m.note.normalize('NFC');
          else if (m.note === null) delete entry.note;
          else if (existingPrev?.note && entry.note === undefined) entry.note = existingPrev.note;
          if (typeof m.label === 'string' && m.label.trim()) entry.label = m.label.normalize('NFC').trim();
          if (typeof m.id === 'string' && m.id.trim()) entry.id = m.id.normalize('NFC').trim();
        }
      }
    } else if (patch.markers && typeof patch.markers === 'object') {
      for (const [name, val] of Object.entries(patch.markers)) {
        const isObj = val && typeof val === 'object';
        const t = resolveTimeVal(
          typeof val === 'number' ? val : (isObj ? (val.time ?? val.timeSec) : undefined),
          isObj ? val.frame : undefined,
        );
        if (!Number.isFinite(t)) continue;
        this.updateMarker(name, t, { upsert: true, ripple: false, recompile: false });
        if (isObj) {
          const entry = this.markers.get(name.normalize('NFC').trim());
          if (entry) {
            if (typeof val.color === 'string') entry.color = val.color.normalize('NFC').trim();
            if (typeof val.note === 'string') entry.note = val.note.normalize('NFC');
            if (typeof val.label === 'string' && val.label.trim()) entry.label = val.label.normalize('NFC').trim();
          }
        }
      }
    }

    // --- Beats CRUD ---
    if (patch.replaceBeats === true) {
      this.beats.clear();
    }
    if (Array.isArray(patch.deletedBeats)) {
      for (const delId of patch.deletedBeats) {
        if (delId == null) continue;
        const normDel = typeof delId === 'string' ? delId.normalize('NFC').trim() : delId;
        this.beats.delete(normDel);
      }
    }
    for (const vb of validatedBeats) {
      if (vb.hasPrev) this.beats.delete(vb.prevKey);
      this.beats.set(vb.key, vb.record);
    }

    // --- Chapters CRUD ---
    if (patch.replaceChapters === true) {
      this.chapters = [];
    }
    if (Array.isArray(patch.deletedChapters) && patch.deletedChapters.length > 0) {
      const delSet = new Set(
        patch.deletedChapters
          .filter((d) => typeof d === 'string' && d.trim())
          .map((d) => d.normalize('NFC').trim()),
      );
      if (delSet.size > 0) {
        this.chapters = this.chapters.filter((c) => !delSet.has(c.title) && !(c.id && delSet.has(c.id)));
      }
    }
    if (validatedChapters.length > 0) {
      for (const vc of validatedChapters) {
        const matchFn = (targetTitle) => (
          this.chapters.find((c) => c.title === targetTitle && c._choreoId == null)
          ?? this.chapters.find((c) => c.title === targetTitle)
        );
        const existing = (vc.normId ? this.chapters.find((c) => c.id === vc.normId) : null)
          ?? (vc.prevTitle ? matchFn(vc.prevTitle) : null)
          ?? matchFn(vc.normTitle);
        if (existing) {
          existing.title = vc.normTitle;
          existing.time = vc.nextTime;
          if (vc.normId) existing.id = vc.normId;
          if (vc.nextDur !== undefined) existing.duration = vc.nextDur;
          if (vc.nextEnd !== undefined) existing.end = vc.nextEnd;
        } else {
          const newCh = { title: vc.normTitle, time: vc.nextTime };
          if (vc.normId) newCh.id = vc.normId;
          if (vc.nextDur !== undefined) newCh.duration = vc.nextDur;
          if (vc.nextEnd !== undefined) newCh.end = vc.nextEnd;
          this.chapters.push(newCh);
        }
      }
      this.chapters.sort((a, b) => a.time - b.time);
    }

    for (const vt of validatedTweens) {
      const { pt, easeFn, easeSpec, easeName } = vt;
      if (pt.choreoKey != null) {
        this._choreoEasingOverrides.set(pt.choreoKey, { easeFn, easeName, easeSpec });
        const tw = this.tweens.find((t) => t._choreoKey === pt.choreoKey);
        if (tw) {
          tw.easeFn = easeFn;
          tw.easeName = easeName;
        }
      } else if (pt.order != null) {
        const tw = this.tweens.find((t) => t._order === pt.order);
        if (tw) {
          tw.easeFn = easeFn;
          tw.easeName = easeName;
        }
      }
    }

    if (Array.isArray(patch.voiceTracks)) {
      for (let i = 0; i < patch.voiceTracks.length; i++) {
        const vt = patch.voiceTracks[i];
        const normBeatId = vt.beatId != null ? String(vt.beatId).normalize('NFC') : null;
        const targetIdx = Number.isInteger(vt.index) ? vt.index : i;
        let existing = null;
        if (normBeatId !== null) {
          existing = this.voiceTracks.find((tr) => tr.beatId != null && String(tr.beatId).normalize('NFC') === normBeatId) ?? null;
        }
        if (!existing && typeof vt.audioPath === 'string' && vt.audioPath.length > 0) {
          existing = this.voiceTracks.find((tr) => tr.audioPath === vt.audioPath || tr.src === vt.audioPath) ?? null;
        }
        if (!existing && targetIdx >= 0 && targetIdx < this.voiceTracks.length) {
          existing = this.voiceTracks[targetIdx];
        }
        if (existing) {
          const nextTime = vt.time !== undefined ? vt.time : vt.start;
          if (nextTime !== undefined) {
            existing.time = nextTime;
            existing.start = nextTime;
          }
          if (vt.durationSec !== undefined) {
            existing.durationSec = vt.durationSec;
            if (existing.adapterResult && typeof existing.adapterResult === 'object') {
              existing.adapterResult = { ...existing.adapterResult, durationSec: vt.durationSec };
            }
          }
          if (vt.volume !== undefined) {
            existing.volume = vt.volume;
            existing.gain = vt.volume;
          }
          if (normBeatId !== null) existing.beatId = normBeatId;
          if (typeof vt.text === 'string') existing.text = vt.text.normalize('NFC');
        }
      }
    }

    if (this._choreographies.length > 0) {
      this.recompileChoreographies();
    }
    this.bake();
    return this;
  }

  /**
   * Snapshot all targets, sort operations chronologically, and pre-capture frozen `from` baselines.
   */
  bake() {
    // Compile any deferred choreographies idempotently before snapshotting
    this._compileChoreographies();

    // Restore any previously snapshotted targets before capturing fresh state on re-bake
    this._resetAllTargets({ lazyCaptureCameras: false });

    const captured = new Set();
    const captureTarget = (obj) => {
      if (!obj || captured.has(obj)) return;
      captured.add(obj);
      if (typeof obj.captureInitialState === 'function') {
        obj.captureInitialState();
      } else {
        const snap = {};
        for (const [k, v] of Object.entries(obj)) {
          if (k.startsWith('_') || typeof v === 'function') continue;
          const cloned = deepClone(v);
          if (cloned !== undefined || v === undefined) {
            snap[k] = cloned;
          }
        }
        this._plainSnapshots.set(obj, snap);
      }
    };

    const bindVisited = new Set();
    for (const root of this._rootNodes) {
      this._bindSubtreeFootLockTargets(root, bindVisited);
      captureTarget(root);
    }
    for (const cam of this._collectAllCameras()) captureTarget(cam);
    for (const target of this._targets) {
      this._bindSubtreeFootLockTargets(target, bindVisited);
      captureTarget(target);
    }
    for (const ac of this.actions) {
      for (const t of getActionTargets(ac)) {
        this._bindTarget(t);
        captureTarget(t);
      }
    }

    this.tweens.sort((a, b) => (a.start - b.start) || (a._order - b._order));
    this.actions.sort((a, b) => (a.start - b.start) || (a._order - b._order));
    this.sfxEvents.sort((a, b) => a.time - b.time);

    this._ops = [...this.tweens, ...this.actions].sort(
      (a, b) => (a.start - b.start) || (a._order - b._order)
    );
    this._hasFpsStepOps = this._ops.some((op) => {
      const s = typeof op.target?.getEffectiveFpsStep === 'function'
        ? op.target.getEffectiveFpsStep()
        : op.target?.fpsStep;
      return typeof s === 'number' && Number.isFinite(s) && s > 0 && s < this.fps;
    });

    const resetSingleTarget = (target) => {
      if (!target || typeof target !== 'object') return;
      if (typeof target.resetToInitialState === 'function') {
        target.resetToInitialState();
      } else if (this._plainSnapshots.has(target)) {
        const snap = this._plainSnapshots.get(target);
        for (const [k, v] of Object.entries(snap)) {
          target[k] = typeof v === 'object' && v !== null ? deepClone(v) : v;
        }
      }
    };

    // Pre-compute frozen `from` baselines per tween using chronological action + tween virtual target state
    const virtualState = new Map();
    const pendingActionsByTarget = new Map();
    const lastActionEndByTarget = new Map();
    const evaluatedActions = new Set();

    const applyVirtualState = (target) => {
      resetSingleTarget(target);
      const stateObj = virtualState.get(target);
      if (!stateObj) return;
      for (const [k, v] of Object.entries(stateObj)) {
        target[k] = typeof v === 'object' && v !== null ? deepClone(v) : v;
      }
    };

    const flushCompletedActions = (target, upToTime) => {
      const list = pendingActionsByTarget.get(target);
      if (!list || list.length === 0) return;

      const ready = [];
      const remaining = [];
      for (const act of list) {
        if (evaluatedActions.has(act)) continue;
        if (act.end <= upToTime + TIME_EPS) {
          ready.push(act);
        } else {
          remaining.push(act);
        }
      }
      pendingActionsByTarget.set(target, remaining);
      if (ready.length === 0) return;

      ready.sort((a, b) => (a.end - b.end) || (a._order - b._order));
      for (const act of ready) {
        if (evaluatedActions.has(act)) continue;
        evaluatedActions.add(act);
        const actTargets = getActionTargets(act);
        const beforeSnaps = new Map();
        for (const at of actTargets) {
          applyVirtualState(at);
          beforeSnaps.set(at, snapshotOwnProps(at));
        }
        try {
          act.fn(1, act.end);
          for (const at of actTargets) {
            const before = beforeSnaps.get(at);
            const after = snapshotOwnProps(at);
            let stateObj = virtualState.get(at);
            if (!stateObj) {
              stateObj = {};
              virtualState.set(at, stateObj);
            }
            for (const [k, v] of Object.entries(after)) {
              if (!Object.hasOwn(before, k) || !propsEqual(before[k], v)) {
                stateObj[k] = typeof v === 'object' && v !== null ? deepClone(v) : v;
              }
            }
          }
        } finally {
          for (const at of actTargets) {
            resetSingleTarget(at);
          }
        }
      }
    };

    for (const op of this._ops) {
      if (op._kind === 'action') {
        if (op.persist !== false) {
          const actTargets = getActionTargets(op);
          for (const at of actTargets) {
            let list = pendingActionsByTarget.get(at);
            if (!list) {
              list = [];
              pendingActionsByTarget.set(at, list);
            }
            list.push(op);
            const prevEnd = lastActionEndByTarget.get(at) ?? -Infinity;
            if (op.end > prevEnd) {
              lastActionEndByTarget.set(at, op.end);
            }
          }
        }
        continue;
      }

      const tw = op;
      flushCompletedActions(tw.target, tw.start);

      let stateObj = virtualState.get(tw.target);
      if (!stateObj) {
        stateObj = {};
        virtualState.set(tw.target, stateObj);
      }
      const resolvedFrom = {};
      for (const [k, endVal] of Object.entries(tw.props)) {
        let startVal;
        if (tw.from && tw.from[k] !== undefined) {
          startVal = deepClone(tw.from[k]);
        } else if (Object.hasOwn(stateObj, k)) {
          startVal = deepClone(stateObj[k]);
        } else {
          const baseVal = tw.target[k];
          startVal = typeof baseVal === 'object' && baseVal !== null ? deepClone(baseVal) : baseVal;
        }
        resolvedFrom[k] = startVal;
        stateObj[k] = typeof endVal === 'object' && endVal !== null ? deepClone(endVal) : endVal;
      }
      tw._resolvedFrom = resolvedFrom;
    }

    this._resetAllTargets();
    this._resolveSpatialPanEvents();

    this._baked = true;
    return this;
  }

  _resolveSpatialPanEvents() {
    let latestRegisteredCam = null;
    for (const c of this._cameras) {
      latestRegisteredCam = c;
    }
    let needsReset = false;
    for (const ev of this.sfxEvents) {
      const target = this._sfxTargets.get(ev) ?? null;
      if (ev._explicitPan || !this.autoSpatialPan || !ev._autoPan || !target) {
        ev._resolvedPan = ev.pan;
        continue;
      }
      const sampleTime = ev._panAt === 'mid'
        ? ev._tweenStart + ev._tweenDuration * 0.5
        : ev._panAt === 'end'
          ? ev._tweenStart + ev._tweenDuration
          : ev.time;
      this._evaluateOpsAt(sampleTime);
      needsReset = true;
      const cam = target?._camera ?? target?._stage?.camera ?? latestRegisteredCam ?? null;
      ev._resolvedPan = computeSpatialPan(target, cam, {
        width: this.width,
        height: this.height,
        t: sampleTime,
        maxPan: this.maxAutoPan,
      });
    }
    if (needsReset) {
      this._resetAllTargets();
    }
  }

  /**
   * Canonical integer-frame deterministic evaluation (or seconds if opts.unit === 'seconds').
   */
  evaluate(frameOrSeconds, opts = {}) {
    if (!Number.isFinite(frameOrSeconds)) {
      throw new TypeError(`Timeline.evaluate expects a finite number, got ${frameOrSeconds}`);
    }
    if (opts && opts.unit === 'seconds') {
      return this.evaluateTime(frameOrSeconds);
    }
    const frame = Math.round(frameOrSeconds);
    return this.evaluateTime(frame / this.fps);
  }

  evaluateFrame(frame) {
    if (!Number.isFinite(frame)) {
      throw new TypeError(`Timeline.evaluateFrame expects a finite frame, got ${frame}`);
    }
    return this.evaluateTime(Math.round(frame) / this.fps);
  }

  seekFrame(frame) {
    return this.evaluateFrame(frame);
  }

  evaluateTime(t) {
    if (!Number.isFinite(t)) {
      throw new TypeError(`Timeline.evaluateTime expects a finite timestamp, got ${t}`);
    }
    if (!this._baked) this.bake();

    this._evalCount++;
    this._lastEvaluatedTime = t;
    this._evaluateOpsAt(t);
  }

  _evaluateOpsAt(t) {
    const prevEvaluatingTime = this._evaluatingTime;
    this._evaluatingTime = t;
    try {
      this._resetAllTargets();

      for (const op of this._ops) {
        const step = typeof op.target?.getEffectiveFpsStep === 'function'
          ? op.target.getEffectiveFpsStep()
          : op.target?.fpsStep;
        const phase = typeof op.target?.getEffectiveFpsPhase === 'function'
          ? op.target.getEffectiveFpsPhase()
          : (op.target?.fpsPhase ?? 0);
        const hasFpsStep = typeof step === 'number' && Number.isFinite(step) && step > 0 && step < this.fps;
        const tEff = hasFpsStep
          ? quantizeTime(t, this.fps, step, phase)
          : t;

        if (tEff + TIME_EPS < op.start) {
          if (hasFpsStep || this._hasFpsStepOps) continue;
          break;
        }

        if (op._kind === 'tween') {
          if (op.duration === 0 || tEff >= op.end - TIME_EPS) {
            for (const [k, endVal] of Object.entries(op.props)) {
              op.target[k] = typeof endVal === 'object' && endVal !== null ? deepClone(endVal) : endVal;
            }
          } else {
            const rawP = clamp((tEff - op.start) / op.duration, 0, 1);
            const eased = op.easeFn(rawP);
            for (const [k, endVal] of Object.entries(op.props)) {
              const startVal = op._resolvedFrom[k];
              op.target[k] = interpolateProp(startVal, endVal, rawP, eased);
            }
          }
        } else {
          // Unified chronological action callback
          if (tEff >= op.end - TIME_EPS) {
            if (op.persist) {
              op.fn(1, tEff);
            } else if (tEff <= op.end + TIME_EPS) {
              op.fn(op.easeFn(1), tEff);
            }
          } else {
            const rawP = clamp((tEff - op.start) / op.duration, 0, 1);
            op.fn(op.easeFn(rawP), tEff);
          }
        }
      }

      // Execute frame-pure Node updaters globally in ascending (priority, regOrder) order
      // BEFORE onTimelineEvaluate() so AlwaysRedraw observes updated values on the same frame.
      const allCameras = this._collectAllCameras();
      const cameraSet = new Set(allCameras);
      const updaterEntries = [];
      const updaterVisited = new Set();
      let treeVisitIdx = 0;
      const collectUpdaters = (obj) => {
        if (!obj || typeof obj !== 'object' || updaterVisited.has(obj) || cameraSet.has(obj)) return;
        updaterVisited.add(obj);
        const myTreeIdx = treeVisitIdx++;
        if (!(obj._updatersSuspended || obj._animUpdatersSuspended) && Array.isArray(obj._updaters) && obj._updaters.length > 0) {
          for (const u of obj._updaters) {
            updaterEntries.push({
              node: obj,
              ref: u,
              fn: u.fn,
              priority: u.priority,
              regOrder: u.regOrder,
              treeIdx: myTreeIdx,
              localOrder: u.localOrder,
            });
          }
        }
        if (Array.isArray(obj.children)) {
          for (const ch of obj.children) collectUpdaters(ch);
        }
      };
      for (const root of this._rootNodes) collectUpdaters(root);
      for (const target of this._targets) collectUpdaters(target);

      if (updaterEntries.length > 0) {
        updaterEntries.sort((a, b) => {
          if (a.priority !== b.priority) return a.priority - b.priority;
          const ra = a.regOrder ?? Infinity;
          const rb = b.regOrder ?? Infinity;
          if (ra !== rb) return ra - rb;
          if (a.treeIdx !== b.treeIdx) return a.treeIdx - b.treeIdx;
          return a.localOrder - b.localOrder;
        });
        for (const entry of updaterEntries) {
          if (entry.node._updatersSuspended || entry.node._animUpdatersSuspended || !entry.node._updaters?.includes(entry.ref)) continue;
          const nodeT = (typeof entry.node._animWarpedTime === 'number' && Number.isFinite(entry.node._animWarpedTime))
            ? entry.node._animWarpedTime
            : t;
          const nodeFrame = Math.round(nodeT * this.fps);
          entry.fn(entry.node, nodeT, nodeFrame, this);
        }
      }

      const evalVisited = new Set();
      const notifyEval = (obj) => {
        if (!obj || typeof obj !== 'object' || evalVisited.has(obj)) return;
        evalVisited.add(obj);
        if (typeof obj.onTimelineEvaluate === 'function') {
          const evalT = (typeof obj._animWarpedTime === 'number' && Number.isFinite(obj._animWarpedTime))
            ? obj._animWarpedTime
            : t;
          obj.onTimelineEvaluate(evalT, this);
        }
        if (Array.isArray(obj.children)) {
          for (const ch of obj.children) notifyEval(ch);
        }
      };
      for (const root of this._rootNodes) notifyEval(root);
      for (const target of this._targets) notifyEval(target);

      // Execute frame-pure Camera updaters AFTER node updaters & onTimelineEvaluate so
      // trackNode() / autoZoom() always observe the current frame's updated node positions/bounds.
      const camUpdaterEntries = [];
      for (let camIdx = 0; camIdx < allCameras.length; camIdx++) {
        const cam = allCameras[camIdx];
        if (!cam || cam._updatersSuspended || cam._animUpdatersSuspended) continue;
        if (!Array.isArray(cam._updaters) || cam._updaters.length === 0) continue;
        for (const u of cam._updaters) {
          camUpdaterEntries.push({
            cam,
            ref: u,
            fn: u.fn,
            priority: u.priority ?? 100,
            regOrder: u.regOrder,
            camIdx,
            localOrder: u.localOrder ?? 0,
          });
        }
      }
      if (camUpdaterEntries.length > 0) {
        camUpdaterEntries.sort((a, b) => {
          if (a.priority !== b.priority) return a.priority - b.priority;
          const ra = a.regOrder ?? Infinity;
          const rb = b.regOrder ?? Infinity;
          if (ra !== rb) return ra - rb;
          if (a.camIdx !== b.camIdx) return a.camIdx - b.camIdx;
          return a.localOrder - b.localOrder;
        });
        const camFrame = Math.round(t * this.fps);
        for (const entry of camUpdaterEntries) {
          if (entry.cam._updatersSuspended || entry.cam._animUpdatersSuspended || !entry.cam._updaters?.includes(entry.ref)) continue;
          entry.fn(entry.cam, t, camFrame, this);
        }
      }
    } finally {
      this._evaluatingTime = prevEvaluatingTime;
    }
  }

  captureTimingSnapshot() {
    const markers = [];
    for (const [key, m] of this.markers.entries()) {
      markers.push([key, { ...m, metadata: m.metadata ? deepClone(m.metadata) : undefined }]);
    }
    const beats = [];
    for (const [key, b] of this.beats.entries()) {
      beats.push([key, { ...b }]);
    }
    const choreoEasingOverrides = [];
    for (const [key, val] of this._choreoEasingOverrides.entries()) {
      choreoEasingOverrides.push([key, val ? { ...val, easeSpec: val.easeSpec ? deepClone(val.easeSpec) : undefined } : val]);
    }
    const sfxEvents = this.sfxEvents.map((ev) => ({
      ev: { ...ev },
      target: this._sfxTargets.get(ev) ?? null,
    }));

    return {
      fps: this.fps,
      cursor: this.cursor,
      durationOverride: this.durationOverride,
      opSeq: this._opSeq,
      sfxSeq: this._sfxSeq,
      choreoSeq: this._choreoSeq,
      markers,
      beats,
      chapters: this.chapters.map((ch) => ({ ...ch })),
      voiceTracks: this.voiceTracks.map((v) => ({
        ...v,
        wordTimings: Array.isArray(v.wordTimings) ? v.wordTimings.map((wt) => ({ ...wt })) : undefined,
      })),
      bgmTracks: this.bgmTracks.map((b) => ({ ...b })),
      ambientScores: this.ambientScores.map((s) => deepClone(s)),
      tweens: this.tweens.map((tw) => ({
        ...tw,
        props: deepClone(tw.props),
        from: tw.from ? deepClone(tw.from) : undefined,
        _resolvedFrom: tw._resolvedFrom ? deepClone(tw._resolvedFrom) : undefined,
        _easeSpec: tw._easeSpec ? deepClone(tw._easeSpec) : undefined,
      })),
      actions: this.actions.map((ac) => {
        const meta = ac.meta ? deepClone(ac.meta) : undefined;
        if (meta && Array.isArray(ac.meta?.targets)) {
          meta.targets = [...ac.meta.targets];
        }
        return { ...ac, meta };
      }),
      sfxEvents,
      choreographies: this._choreographies.map((entry) => ({
        ...entry,
        opts: { ...entry.opts },
      })),
      choreoEasingOverrides,
    };
  }

  restoreTimingSnapshot(snap) {
    if (!snap || typeof snap !== 'object') {
      throw new TypeError('restoreTimingSnapshot requires a snapshot object');
    }
    if (typeof snap.fps === 'number' && Number.isFinite(snap.fps) && snap.fps > 0) {
      this.fps = snap.fps;
    }
    this.cursor = snap.cursor;
    this.durationOverride = snap.durationOverride;
    this._opSeq = snap.opSeq;
    this._sfxSeq = snap.sfxSeq;
    this._choreoSeq = snap.choreoSeq;

    this.markers.clear();
    for (const [k, m] of snap.markers) {
      this.markers.set(k, { ...m, metadata: m.metadata ? deepClone(m.metadata) : undefined });
    }

    this.beats.clear();
    for (const [k, b] of snap.beats) {
      this.beats.set(k, { ...b });
    }

    this.chapters = snap.chapters.map((ch) => ({ ...ch }));
    this.voiceTracks = snap.voiceTracks.map((v) => ({
      ...v,
      wordTimings: Array.isArray(v.wordTimings) ? v.wordTimings.map((wt) => ({ ...wt })) : undefined,
    }));
    this.bgmTracks = snap.bgmTracks.map((b) => ({ ...b }));
    this.ambientScores = Array.isArray(snap.ambientScores)
      ? snap.ambientScores.map((s) => deepClone(s))
      : [];
    this.tweens = snap.tweens.map((tw) => ({
      ...tw,
      props: deepClone(tw.props),
      from: tw.from ? deepClone(tw.from) : undefined,
      _resolvedFrom: tw._resolvedFrom ? deepClone(tw._resolvedFrom) : undefined,
      _easeSpec: tw._easeSpec ? deepClone(tw._easeSpec) : undefined,
    }));
    this.actions = snap.actions.map((ac) => {
      const meta = ac.meta ? deepClone(ac.meta) : undefined;
      if (meta && Array.isArray(ac.meta?.targets)) {
        meta.targets = [...ac.meta.targets];
      }
      return { ...ac, meta };
    });

    this._sfxTargets = new WeakMap();
    this.sfxEvents = snap.sfxEvents.map(({ ev, target }) => {
      const copy = { ...ev };
      if (target) this._sfxTargets.set(copy, target);
      return copy;
    });

    this._choreographies = snap.choreographies.map((entry) => ({
      ...entry,
      opts: { ...entry.opts },
    }));
    this._choreoEasingOverrides.clear();
    for (const [k, val] of snap.choreoEasingOverrides) {
      this._choreoEasingOverrides.set(
        k,
        val ? { ...val, easeSpec: val.easeSpec ? deepClone(val.easeSpec) : undefined } : val
      );
    }

    this._ops = [...this.tweens, ...this.actions].sort(
      (a, b) => (a.start - b.start) || (a._order - b._order)
    );
    this._baked = false;
    return this;
  }

  /**
   * Emit Interface Contract 2 AudioEventGraph for OfflineMixer & WebAudioPlayer parity.
   */
  toAudioEventGraph() {
    if (!this._baked) this.bake();

    const graphDuration = this.getDuration();
    const graph = {
      durationSec: graphDuration,
      sampleRate: 48000,
      channels: 2,
      sfxEvents: this.sfxEvents.map((ev) => {
        const out = {
          time: ev.time,
          preset: ev.preset,
          volume: ev.volume,
          pitch: ev.pitch,
          pan: ev._explicitPan ? ev.pan : (ev._resolvedPan ?? ev.pan),
          seed: ev.seed,
        };
        if (ev.sampleId !== undefined) out.sampleId = ev.sampleId;
        if (ev.reverb !== undefined) out.reverb = ev.reverb;
        if (ev.sfxDuration !== undefined) out.sfxDuration = ev.sfxDuration;
        return out;
      }),
      voiceTracks: this.voiceTracks.map((v) => {
        const out = {
          time: v.time,
          volume: v.volume,
        };
        if (Number.isFinite(v.durationSec) && v.durationSec > 0) out.durationSec = v.durationSec;
        if (v.beatId !== undefined) out.beatId = v.beatId;
        if (v.audioPath !== undefined) out.audioPath = v.audioPath;
        if (v.adapterResult !== undefined) out.adapterResult = v.adapterResult;
        if (v.pcm !== undefined) out.pcm = v.pcm;
        if (v.pitch !== undefined) out.pitch = v.pitch;
        if (v.pan !== undefined) out.pan = v.pan;
        if (v.reverb !== undefined) out.reverb = v.reverb;
        return out;
      }),
      bgmTracks: this.bgmTracks.map((b) => {
        const out = {
          time: b.time,
          audioPath: b.audioPath,
          volume: b.volume,
          duckTo: b.duckTo,
          loop: b.loop,
        };
        if (b.end !== undefined && b.end !== null) out.end = b.end;
        if (b.fadeIn !== undefined) out.fadeIn = b.fadeIn;
        if (b.fadeOut !== undefined) out.fadeOut = b.fadeOut;
        return out;
      }),
      ambientScores: this.ambientScores.map((s) => {
        const start = Math.max(0, s.time ?? 0);
        const resolvedDuration = s.durationSec != null && Number.isFinite(s.durationSec)
          ? s.durationSec
          : Math.max(0.1, (s.end ?? graphDuration) - start);
        const out = {
          time: start,
          start,
          durationSec: resolvedDuration,
          preset: s.preset,
          recipe: {
            ...s.recipe,
            durationSec: resolvedDuration,
          },
          volume: s.volume,
          duckTo: s.duckTo,
          fadeIn: s.fadeIn,
          fadeOut: s.fadeOut,
          reverb: s.reverb,
          loop: s.loop,
          seed: s.seed,
        };
        if (s.end !== undefined && s.end !== null) out.end = s.end;
        if (s.pcm) out.pcm = s.pcm;
        return out;
      }),
    };
    if (this.reverb != null) {
      graph.reverb = this.reverb;
    }
    return graph;
  }

  checkVoiceoverOverlaps(opts = {}) {
    return validateVoiceoverSchedule(this.voiceTracks, this.beats, { ...opts, strict: false });
  }

  validateVoiceoverSchedule(opts = {}) {
    return validateVoiceoverSchedule(this.voiceTracks, this.beats, opts);
  }

  autoSlackVoiceover(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const res = autoSlackVoiceoverSchedule(this.beats, this.voiceTracks, safeOpts);
    if (!res.reflowed) {
      return res;
    }

    const shiftByBeatId = new Map(res.shifts.map((s) => [s.beatId, s]));
    for (const updatedBeat of res.beats) {
      const target = this.beats.get(updatedBeat.id);
      if (target) {
        target.start = updatedBeat.start;
        target.end = updatedBeat.end;
        target.duration = updatedBeat.duration;
      }
    }

    for (let i = 0; i < this.voiceTracks.length && i < res.voiceTracks.length; i++) {
      this.voiceTracks[i].time = res.voiceTracks[i].time;
      this.voiceTracks[i].start = res.voiceTracks[i].start;
    }

    for (const marker of this.markers.values()) {
      if (marker.locked) continue;
      const boundBeatId = marker.metadata?.beatId ?? (this.beats.has(marker.name) ? marker.name : null);
      if (boundBeatId && shiftByBeatId.has(boundBeatId)) {
        const sh = shiftByBeatId.get(boundBeatId);
        marker.time = Math.max(0, Number((marker.time + sh.deltaSec).toFixed(6)));
      }
    }

    if (this._choreographies.length > 0 && safeOpts.recompile !== false) {
      this.recompileChoreographies();
    }
    if (this.durationOverride != null && safeOpts.extendDuration !== false) {
      this.durationOverride = Math.max(this.durationOverride, res.totalDurationSec, this._computeMaxEventEnd());
    }
    this._baked = false;
    return res;
  }
}

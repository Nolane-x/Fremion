/**
 * Fremion Automated Audio QA Auditor (`W5-M5` Track 5A)
 *
 * 100% browser-safe pure ESM (zero static `node:*`, `render/*`, `studio/*` imports).
 * Verifies broadcast loudness (-14 LUFS), 4x oversampled true-peak headroom,
 * Int16 clipping & non-finite PCM samples, voiceover beat overlaps,
 * concurrent BGM/AmbientScore/SFX gain headroom, and A/V duration sync.
 */

import {
  DEFAULT_TARGET_LUFS,
  DEFAULT_TRUE_PEAK_DB,
  measureLoudnessLufs,
} from '../audio/loudness.js';
import { validateVoiceoverSchedule } from '../core/timeline.js';

const DEFAULT_SEVERE_TRUE_PEAK_DB = -0.3;
const DEFAULT_LUFS_TOLERANCE = 1.0;
const DEFAULT_AV_SYNC_TOLERANCE_SEC = 0.10;
const DEFAULT_MAX_BED_GAIN = 1.25;
const DEFAULT_VO_TOLERANCE_SEC = 0.05;
const DEFAULT_SFX_SLICE_DURATION_SEC = 0.25;
const SILENCE_RMS_THRESHOLD = 1e-7;

function nfc(val) {
  return String(val ?? '').normalize('NFC');
}

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function assertFiniteNumber(val, name, { min = -Infinity, max = Infinity, exclusiveMin = false } = {}) {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new RangeError(`${name} must be a finite number, got ${val}`);
  }
  if (exclusiveMin ? val <= min : val < min) {
    throw new RangeError(`${name} must be ${exclusiveMin ? '>' : '>='} ${min}, got ${val}`);
  }
  if (val > max) {
    throw new RangeError(`${name} must be <= ${max}, got ${val}`);
  }
  return val;
}

function validateAudioOptions(rawOpts = {}) {
  if (rawOpts !== undefined && rawOpts !== null && !isPlainObject(rawOpts)) {
    throw new TypeError('AudioAuditor options must be a plain object');
  }
  const o = rawOpts ?? {};

  const targetLufs = assertFiniteNumber(o.targetLufs ?? DEFAULT_TARGET_LUFS, 'targetLufs', { min: -70, max: 0, exclusiveMin: true });
  const lufsTolerance = assertFiniteNumber(o.lufsTolerance ?? DEFAULT_LUFS_TOLERANCE, 'lufsTolerance', { min: 0 });
  const maxTruePeakDb = assertFiniteNumber(o.maxTruePeakDb ?? DEFAULT_TRUE_PEAK_DB, 'maxTruePeakDb', { min: -30, max: 0 });
  const severeTruePeakDb = assertFiniteNumber(
    o.severeTruePeakDb ?? Math.max(maxTruePeakDb, DEFAULT_SEVERE_TRUE_PEAK_DB),
    'severeTruePeakDb',
    { min: -30, max: 0 },
  );
  if (severeTruePeakDb < maxTruePeakDb) {
    throw new RangeError(`severeTruePeakDb (${severeTruePeakDb}) must be >= maxTruePeakDb (${maxTruePeakDb})`);
  }
  const avSyncToleranceSec = assertFiniteNumber(
    o.avSyncToleranceSec ?? DEFAULT_AV_SYNC_TOLERANCE_SEC,
    'avSyncToleranceSec',
    { min: 0 },
  );
  const maxBedGain = assertFiniteNumber(o.maxBedGain ?? DEFAULT_MAX_BED_GAIN, 'maxBedGain', { min: 0, exclusiveMin: true });
  const voToleranceSec = assertFiniteNumber(
    o.voToleranceSec ?? o.toleranceSec ?? DEFAULT_VO_TOLERANCE_SEC,
    'voToleranceSec',
    { min: 0 },
  );
  const minBreathingGapSec = o.minBreathingGapSec !== undefined && o.minBreathingGapSec !== null
    ? assertFiniteNumber(o.minBreathingGapSec, 'minBreathingGapSec', { min: 0 })
    : 0;

  let expectedDurationSec = null;
  if (o.expectedDurationSec !== undefined && o.expectedDurationSec !== null) {
    expectedDurationSec = assertFiniteNumber(o.expectedDurationSec, 'expectedDurationSec', { min: 0 });
  }

  let sampleRate = null;
  if (o.sampleRate !== undefined && o.sampleRate !== null) {
    sampleRate = assertFiniteNumber(o.sampleRate, 'sampleRate', { min: 0, exclusiveMin: true });
  }

  return {
    targetLufs,
    lufsTolerance,
    maxTruePeakDb,
    severeTruePeakDb,
    avSyncToleranceSec,
    maxBedGain,
    voToleranceSec,
    minBreathingGapSec,
    expectedDurationSec,
    sampleRate,
    allowSilence: Boolean(o.allowSilence ?? false),
    strictLoudness: o.strictLoudness !== false,
    strictTruePeak: Boolean(o.strictTruePeak ?? false),
    beats: o.beats ?? null,
  };
}

function normalizeBuffersInput(buffersOrSamples, opts) {
  if (buffersOrSamples === null || buffersOrSamples === undefined || typeof buffersOrSamples !== 'object') {
    throw new TypeError('auditAudioMix requires an audio buffer object ({ left, right } or { samples })');
  }
  if (Array.isArray(buffersOrSamples)) {
    throw new TypeError('auditAudioMix requires a Float32Array buffer object, not an Array');
  }

  let left = null;
  let right = null;
  let channels = 1;
  let explicitSampleRate = null;
  let explicitDurationSec = null;

  if (buffersOrSamples instanceof Float32Array) {
    left = buffersOrSamples;
    channels = 1;
  } else {
    if (buffersOrSamples.sampleRate !== undefined && buffersOrSamples.sampleRate !== null) {
      explicitSampleRate = assertFiniteNumber(buffersOrSamples.sampleRate, 'buffersOrSamples.sampleRate', {
        min: 0,
        exclusiveMin: true,
      });
    }
    if (buffersOrSamples.durationSec !== undefined && buffersOrSamples.durationSec !== null) {
      explicitDurationSec = assertFiniteNumber(buffersOrSamples.durationSec, 'buffersOrSamples.durationSec', {
        min: 0,
      });
    }

    if ('left' in buffersOrSamples && buffersOrSamples.left !== undefined) {
      if (!(buffersOrSamples.left instanceof Float32Array)) {
        throw new TypeError('Audio buffer "left" must be a Float32Array');
      }
      left = buffersOrSamples.left;
      if (buffersOrSamples.right !== undefined && buffersOrSamples.right !== null) {
        if (!(buffersOrSamples.right instanceof Float32Array)) {
          throw new TypeError('Audio buffer "right" must be a Float32Array');
        }
        if (buffersOrSamples.left.length !== buffersOrSamples.right.length) {
          throw new RangeError(
            `Audio buffer left.length (${buffersOrSamples.left.length}) must equal right.length (${buffersOrSamples.right.length})`,
          );
        }
        right = buffersOrSamples.right;
        channels = 2;
      }
    } else if ('samples' in buffersOrSamples && buffersOrSamples.samples !== undefined) {
      if (buffersOrSamples.samples instanceof Float32Array) {
        left = buffersOrSamples.samples;
        channels = 1;
      } else if (
        Array.isArray(buffersOrSamples.samples)
        && buffersOrSamples.samples.length > 0
        && buffersOrSamples.samples.every((c) => c instanceof Float32Array)
      ) {
        left = buffersOrSamples.samples[0];
        if (buffersOrSamples.samples.length >= 2) {
          right = buffersOrSamples.samples[1];
          if (left.length !== right.length) {
            throw new RangeError(
              `Audio samples[0].length (${left.length}) must equal samples[1].length (${right.length})`,
            );
          }
          channels = 2;
        }
      } else {
        throw new TypeError('Audio buffer "samples" must be a Float32Array or [left, right] Float32Arrays');
      }
    } else if ('mono' in buffersOrSamples && buffersOrSamples.mono !== undefined) {
      if (!(buffersOrSamples.mono instanceof Float32Array)) {
        throw new TypeError('Audio buffer "mono" must be a Float32Array');
      }
      left = buffersOrSamples.mono;
      channels = 1;
    } else if (
      Array.isArray(buffersOrSamples.channels)
      && buffersOrSamples.channels.length > 0
      && buffersOrSamples.channels.every((c) => c instanceof Float32Array)
    ) {
      left = buffersOrSamples.channels[0];
      if (buffersOrSamples.channels.length >= 2) {
        right = buffersOrSamples.channels[1];
        if (left.length !== right.length) {
          throw new RangeError(
            `Audio channels[0].length (${left.length}) must equal channels[1].length (${right.length})`,
          );
        }
        channels = 2;
      }
    } else {
      throw new TypeError('Audio buffer object must provide { left: Float32Array } or { samples: Float32Array }');
    }
  }

  const sampleRate = explicitSampleRate ?? opts.sampleRate ?? 48000;
  assertFiniteNumber(sampleRate, 'sampleRate', { min: 0, exclusiveMin: true });

  return {
    left,
    right,
    channels,
    len: left.length,
    sampleRate,
    explicitDurationSec,
  };
}

function isTimelineLike(obj) {
  return Boolean(
    obj
    && typeof obj === 'object'
    && (
      typeof obj.toAudioEventGraph === 'function'
      || typeof obj.getDuration === 'function'
      || (Array.isArray(obj.voiceTracks) && obj.beats instanceof Map)
    ),
  );
}

function isAudioEventGraphLike(obj) {
  if (!isPlainObject(obj)) return false;
  return (
    'sfxEvents' in obj
    || 'voiceTracks' in obj
    || 'bgmTracks' in obj
    || 'ambientScores' in obj
    || 'durationSec' in obj
  );
}

function resolveGraphObject(timelineOrGraph, opts) {
  if (!timelineOrGraph || typeof timelineOrGraph !== 'object' || Array.isArray(timelineOrGraph)) {
    throw new TypeError('auditAudioGraph requires a Timeline instance or AudioEventGraph object');
  }

  const isTimeline = isTimelineLike(timelineOrGraph);
  if (!isTimeline && !isAudioEventGraphLike(timelineOrGraph)) {
    throw new TypeError('auditAudioGraph requires a valid Timeline or AudioEventGraph object');
  }

  const graphObj = typeof timelineOrGraph.toAudioEventGraph === 'function'
    ? timelineOrGraph.toAudioEventGraph()
    : timelineOrGraph;

  if (!graphObj || typeof graphObj !== 'object') {
    throw new TypeError('Timeline.toAudioEventGraph() did not return an object');
  }

  for (const field of ['sfxEvents', 'voiceTracks', 'bgmTracks', 'ambientScores']) {
    if (graphObj[field] !== undefined && !Array.isArray(graphObj[field])) {
      throw new TypeError(`AudioEventGraph.${field} must be an Array`);
    }
  }

  const timelineVoiceTracks = isTimeline && Array.isArray(timelineOrGraph.voiceTracks)
    ? timelineOrGraph.voiceTracks
    : null;
  const graphVoiceTracks = Array.isArray(graphObj.voiceTracks) ? graphObj.voiceTracks : [];
  const rawVoiceTracks = timelineVoiceTracks ?? graphVoiceTracks;

  const beats = opts.beats
    ?? (isTimeline ? timelineOrGraph.beats : null)
    ?? graphObj.beats
    ?? null;

  const durationSec = Number.isFinite(graphObj.durationSec)
    ? graphObj.durationSec
    : (isTimeline && typeof timelineOrGraph.getDuration === 'function'
      ? timelineOrGraph.getDuration()
      : null);

  return {
    isTimeline,
    durationSec,
    sampleRate: Number.isFinite(graphObj.sampleRate) ? graphObj.sampleRate : 48000,
    beats,
    voiceTracks: rawVoiceTracks,
    bgmTracks: Array.isArray(graphObj.bgmTracks) ? graphObj.bgmTracks : [],
    ambientScores: Array.isArray(graphObj.ambientScores) ? graphObj.ambientScores : [],
    sfxEvents: Array.isArray(graphObj.sfxEvents) ? graphObj.sfxEvents : [],
  };
}

function hasAnyEntries(beats) {
  if (!beats) return false;
  if (beats instanceof Map) return beats.size > 0;
  if (Array.isArray(beats)) return beats.length > 0;
  if (typeof beats === 'object') return Object.keys(beats).length > 0;
  return false;
}

function resolveVoiceDurationSec(track, fallbackSampleRate) {
  if (!track || typeof track !== 'object') return null;
  const adapterDur = track.adapterResult?.durationSec;
  if (typeof adapterDur === 'number' && Number.isFinite(adapterDur) && adapterDur > 0) {
    return adapterDur;
  }
  const directDur = track.durationSec;
  if (typeof directDur === 'number' && Number.isFinite(directDur) && directDur > 0) {
    return directDur;
  }
  const pcm = track.pcm ?? track.adapterResult?.pcm;
  if (pcm?.left && typeof pcm.left.length === 'number') {
    const sr = Number.isFinite(pcm.sampleRate) && pcm.sampleRate > 0 ? pcm.sampleRate : fallbackSampleRate;
    return pcm.left.length / sr;
  }
  return null;
}

function evaluateGraphChecks(resolvedGraph, opts) {
  const violations = [];
  const sampleRate = resolvedGraph.sampleRate || opts.sampleRate || 48000;

  // 1. Validate gains/volumes across all tracks and cues
  const checkItemGain = (item, kind, idx, defaultVol) => {
    if (!item || typeof item !== 'object') return defaultVol;
    const rawTime = item.time ?? item.start;
    if (rawTime !== undefined && rawTime !== null && (typeof rawTime !== 'number' || !Number.isFinite(rawTime) || rawTime < 0)) {
      violations.push({
        rule: 'audio-invalid-gain',
        severity: 'error',
        message: nfc(`${kind}[${idx}] has invalid time ${String(rawTime)}`),
        details: { kind, index: idx, field: 'time', value: rawTime },
      });
    }

    const hasVol = item.volume !== undefined && item.volume !== null;
    const hasGain = item.gain !== undefined && item.gain !== null;
    const rawVol = hasVol ? item.volume : (hasGain ? item.gain : defaultVol);
    if (typeof rawVol !== 'number' || !Number.isFinite(rawVol) || rawVol < 0) {
      violations.push({
        rule: 'audio-invalid-gain',
        severity: 'error',
        message: nfc(`${kind}[${idx}] has invalid negative or non-finite gain (${String(rawVol)})`),
        details: { kind, index: idx, field: hasVol ? 'volume' : 'gain', value: rawVol },
      });
    }

    if (item.duckTo !== undefined && item.duckTo !== null) {
      if (typeof item.duckTo !== 'number' || !Number.isFinite(item.duckTo) || item.duckTo < 0 || item.duckTo > 1) {
        violations.push({
          rule: 'audio-invalid-gain',
          severity: 'error',
          message: nfc(`${kind}[${idx}] has invalid duckTo (${String(item.duckTo)}); expected [0, 1]`),
          details: { kind, index: idx, field: 'duckTo', value: item.duckTo },
        });
      }
    }

    return typeof rawVol === 'number' && Number.isFinite(rawVol) && rawVol >= 0 ? rawVol : 0;
  };

  const voiceIntervals = [];
  let hasExplicitVoiceDuration = false;
  const normalizedVoiceTracks = [];

  for (let i = 0; i < resolvedGraph.voiceTracks.length; i++) {
    const tr = resolvedGraph.voiceTracks[i];
    checkItemGain(tr, 'voiceTrack', i, 1.0);
    if (!tr || typeof tr !== 'object') continue;

    const start = Number.isFinite(tr.time) ? Math.max(0, tr.time) : (Number.isFinite(tr.start) ? Math.max(0, tr.start) : 0);
    const dur = resolveVoiceDurationSec(tr, sampleRate);
    if (dur !== null && dur > 0) {
      hasExplicitVoiceDuration = true;
      voiceIntervals.push({ start, end: start + dur, idx: i, beatId: tr.beatId ?? null });
    }
    normalizedVoiceTracks.push({
      ...tr,
      time: start,
      durationSec: dur ?? 0,
    });
  }

  // 2. Voiceover beat-grid & interval overlap checks
  let voOverlapCount = 0;
  const hasBeats = hasAnyEntries(resolvedGraph.beats);
  if (normalizedVoiceTracks.length > 0 && (hasBeats || hasExplicitVoiceDuration)) {
    const voRes = validateVoiceoverSchedule(
      normalizedVoiceTracks,
      resolvedGraph.beats ?? new Map(),
      { toleranceSec: opts.voToleranceSec, strict: false },
    );

    const seenPairs = new Set();
    for (const ov of voRes.overlaps) {
      voOverlapCount += 1;
      seenPairs.add(`${ov.type}:${ov.beatId}:${ov.nextBeatId ?? ''}`);
      violations.push({
        rule: 'audio-vo-overlap',
        severity: 'error',
        message: nfc(
          ov.type === 'beat-overflow'
            ? `Voiceover beat "${ov.beatId}" overflows slot by ${ov.overflowSec.toFixed(3)}s`
            : `Voiceover overlap between "${ov.beatId}" and "${ov.nextBeatId}" (${ov.overflowSec.toFixed(3)}s)`,
        ),
        details: { ...ov },
      });
    }

    if (opts.minBreathingGapSec > 0 && voiceIntervals.length > 1) {
      const sortedVo = voiceIntervals.slice().sort((a, b) => (a.start - b.start) || (a.end - b.end));
      let activeEndVo = sortedVo[0];
      for (let i = 1; i < sortedVo.length; i++) {
        const curr = sortedVo[i];
        const gap = curr.start - activeEndVo.end;
        if (gap < opts.minBreathingGapSec - 1e-6 && gap >= -opts.voToleranceSec) {
          const prevId = activeEndVo.beatId ?? `track_${activeEndVo.idx}`;
          const currId = curr.beatId ?? `track_${curr.idx}`;
          if (!seenPairs.has(`track-overlap:${prevId}:${currId}`)) {
            voOverlapCount += 1;
            violations.push({
              rule: 'audio-vo-overlap',
              severity: 'error',
              message: nfc(
                `Insufficient voiceover breathing gap (${gap.toFixed(3)}s < ${opts.minBreathingGapSec.toFixed(3)}s) between "${prevId}" and "${currId}"`,
              ),
              details: {
                type: 'insufficient-gap',
                beatId: prevId,
                nextBeatId: currId,
                gapSec: Number(gap.toFixed(6)),
                minBreathingGapSec: opts.minBreathingGapSec,
              },
            });
          }
        }
        if (curr.end > activeEndVo.end) {
          activeEndVo = curr;
        }
      }
    }
  }

  // 3. Concurrent BGM + AmbientScore + SFX gain headroom check
  const graphDur = Number.isFinite(resolvedGraph.durationSec) && resolvedGraph.durationSec > 0
    ? resolvedGraph.durationSec
    : 1.0;

  const bedAndSfxIntervals = [];
  const boundaryPoints = new Set([0, graphDur]);

  for (let i = 0; i < resolvedGraph.bgmTracks.length; i++) {
    const bgm = resolvedGraph.bgmTracks[i];
    const vol = checkItemGain(bgm, 'bgmTrack', i, 0.14);
    if (!bgm || typeof bgm !== 'object') continue;
    const start = Number.isFinite(bgm.time) ? Math.max(0, bgm.time) : 0;
    const end = Number.isFinite(bgm.end) && bgm.end > start ? bgm.end : Math.max(start + 0.01, graphDur);
    const duckTo = Number.isFinite(bgm.duckTo) ? Math.max(0, Math.min(1, bgm.duckTo)) : 0.28;
    bedAndSfxIntervals.push({ kind: 'bgm', start, end, vol, duckTo });
    boundaryPoints.add(start);
    boundaryPoints.add(end);
  }

  for (let i = 0; i < resolvedGraph.ambientScores.length; i++) {
    const sc = resolvedGraph.ambientScores[i];
    const vol = checkItemGain(sc, 'ambientScore', i, 0.16);
    if (!sc || typeof sc !== 'object') continue;
    const start = Number.isFinite(sc.time) ? Math.max(0, sc.time) : (Number.isFinite(sc.start) ? Math.max(0, sc.start) : 0);
    const dur = Number.isFinite(sc.durationSec) && sc.durationSec > 0
      ? sc.durationSec
      : (Number.isFinite(sc.end) && sc.end > start ? sc.end - start : Math.max(0.01, graphDur - start));
    const end = Number.isFinite(sc.end) && sc.end > start ? sc.end : start + dur;
    const duckTo = Number.isFinite(sc.duckTo) ? Math.max(0, Math.min(1, sc.duckTo)) : 0.28;
    bedAndSfxIntervals.push({ kind: 'ambient', start, end, vol, duckTo });
    boundaryPoints.add(start);
    boundaryPoints.add(end);
  }

  for (let i = 0; i < resolvedGraph.sfxEvents.length; i++) {
    const sfx = resolvedGraph.sfxEvents[i];
    const vol = checkItemGain(sfx, 'sfxEvent', i, 0.75);
    if (!sfx || typeof sfx !== 'object') continue;
    const start = Number.isFinite(sfx.time) ? Math.max(0, sfx.time) : 0;
    const dur = Number.isFinite(sfx.sfxDuration) && sfx.sfxDuration > 0
      ? sfx.sfxDuration
      : (Number.isFinite(sfx.duration) && sfx.duration > 0 && sfx._tweenDuration === undefined
        ? sfx.duration
        : DEFAULT_SFX_SLICE_DURATION_SEC);
    const end = start + dur;
    bedAndSfxIntervals.push({ kind: 'sfx', start, end, vol, duckTo: 1.0 });
    boundaryPoints.add(start);
    boundaryPoints.add(end);
  }

  for (const vi of voiceIntervals) {
    boundaryPoints.add(vi.start);
    boundaryPoints.add(vi.end);
  }

  const pts = [...boundaryPoints].filter((t) => Number.isFinite(t) && t >= 0).sort((a, b) => a - b);
  let peakConcurrentGain = 0;
  let peakUnduckedBedGain = 0;
  let peakGainTimeSec = 0;

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    if (b - a <= 1e-9) continue;
    const tMid = (a + b) * 0.5;
    const voiceActive = voiceIntervals.some((vi) => tMid >= vi.start && tMid <= vi.end);

    let sliceGain = 0;
    let sliceBedUnducked = 0;
    for (const item of bedAndSfxIntervals) {
      if (tMid >= item.start && tMid <= item.end) {
        if (item.kind === 'bgm' || item.kind === 'ambient') {
          sliceBedUnducked += item.vol;
          sliceGain += item.vol * (voiceActive ? item.duckTo : 1.0);
        } else {
          sliceGain += item.vol;
        }
      }
    }
    if (sliceGain > peakConcurrentGain) {
      peakConcurrentGain = sliceGain;
      peakGainTimeSec = tMid;
    }
    if (sliceBedUnducked > peakUnduckedBedGain) {
      peakUnduckedBedGain = sliceBedUnducked;
    }
  }

  if (peakConcurrentGain > opts.maxBedGain) {
    violations.push({
      rule: 'audio-bed-clipping-risk',
      severity: 'warning',
      message: nfc(
        `Peak concurrent audio gain ${peakConcurrentGain.toFixed(3)} exceeds ${opts.maxBedGain.toFixed(2)} at ${peakGainTimeSec.toFixed(2)}s`,
      ),
      details: {
        peakConcurrentGain: Number(peakConcurrentGain.toFixed(4)),
        peakUnduckedBedGain: Number(peakUnduckedBedGain.toFixed(4)),
        maxBedGain: opts.maxBedGain,
        timeSec: Number(peakGainTimeSec.toFixed(4)),
      },
    });
  }

  return {
    violations,
    metrics: {
      durationSec: resolvedGraph.durationSec,
      voiceTrackCount: resolvedGraph.voiceTracks.length,
      bgmTrackCount: resolvedGraph.bgmTracks.length,
      ambientScoreCount: resolvedGraph.ambientScores.length,
      sfxEventCount: resolvedGraph.sfxEvents.length,
      voOverlapCount,
      peakConcurrentGain: Number(peakConcurrentGain.toFixed(4)),
      peakUnduckedBedGain: Number(peakUnduckedBedGain.toFixed(4)),
    },
  };
}

function buildReport(violations, metrics) {
  const errors = violations.filter((v) => v.severity === 'error');
  const warnings = violations.filter((v) => v.severity === 'warning');
  return {
    auditor: 'audio',
    passed: errors.length === 0,
    errors,
    warnings,
    metrics,
  };
}

/**
 * Audit an AudioEventGraph or Timeline instance without requiring rendered PCM samples.
 */
export function auditAudioGraph(timelineOrGraph, opts = {}) {
  const validOpts = validateAudioOptions(opts);
  const resolved = resolveGraphObject(timelineOrGraph, validOpts);
  const { violations, metrics } = evaluateGraphChecks(resolved, validOpts);
  return buildReport(violations, metrics);
}

/**
 * Audit rendered PCM mix buffers (and optional Timeline / AudioEventGraph).
 */
export function auditAudioMix(buffersOrSamples, graph = null, opts = {}) {
  const validOpts = validateAudioOptions(opts);
  const resolvedGraph = graph !== null && graph !== undefined
    ? resolveGraphObject(graph, validOpts)
    : null;

  const bufOpts = resolvedGraph && !validOpts.sampleRate
    ? { ...validOpts, sampleRate: resolvedGraph.sampleRate }
    : validOpts;
  const audio = normalizeBuffersInput(buffersOrSamples, bufOpts);

  const violations = [];

  // 1. Scan raw samples for non-finite values, Int16 clipping (>= 1.0), and RMS energy
  let nonFiniteCount = 0;
  let firstNonFinite = null;
  let clippedSampleCount = 0;
  let maxSamplePeak = 0;
  let sumSq = 0;
  let finiteCount = 0;

  const scanChannel = (arr, chName) => {
    for (let i = 0; i < audio.len; i++) {
      const v = arr[i];
      if (!Number.isFinite(v)) {
        nonFiniteCount += 1;
        if (!firstNonFinite) {
          firstNonFinite = { channel: chName, sampleIndex: i, value: String(v) };
        }
        continue;
      }
      finiteCount += 1;
      const a = v < 0 ? -v : v;
      if (a > maxSamplePeak) maxSamplePeak = a;
      if (a >= 1.0) clippedSampleCount += 1;
      sumSq += v * v;
    }
  };

  scanChannel(audio.left, 'left');
  if (audio.channels === 2 && audio.right) {
    scanChannel(audio.right, 'right');
  }

  const rms = finiteCount > 0 ? Math.sqrt(sumSq / finiteCount) : 0;

  if (nonFiniteCount > 0) {
    violations.push({
      rule: 'audio-non-finite-sample',
      severity: 'error',
      message: nfc(`Audio buffer contains ${nonFiniteCount} non-finite sample(s)`),
      details: { nonFiniteCount, firstNonFinite },
    });
  }

  if (clippedSampleCount > 0) {
    violations.push({
      rule: 'audio-sample-clipping',
      severity: 'error',
      message: nfc(`Audio buffer clips Int16 full scale (${clippedSampleCount} sample(s) >= 1.0, peak=${maxSamplePeak.toFixed(4)})`),
      details: { clippedSampleCount, maxSamplePeak: Number(maxSamplePeak.toFixed(6)) },
    });
  }

  // 2. Measure ITU-R BS.1770-4 Loudness & 4x Oversampled True Peak
  const loudnessInput = audio.channels === 2 && audio.right
    ? { left: audio.left, right: audio.right, sampleRate: audio.sampleRate }
    : { mono: audio.left, sampleRate: audio.sampleRate, channels: 1 };
  const lufs = measureLoudnessLufs(loudnessInput, { sampleRate: audio.sampleRate });

  const isDigitalSilence = rms <= SILENCE_RMS_THRESHOLD;
  const isSubThresholdAudible = !isDigitalSilence && !Number.isFinite(lufs.integratedLufs);
  if (isDigitalSilence && !validOpts.allowSilence) {
    violations.push({
      rule: 'audio-silent-mix',
      severity: 'error',
      message: nfc('Audio mix is digital silence / dead air'),
      details: {
        integratedLufs: lufs.integratedLufs,
        rms,
      },
    });
  } else if (isSubThresholdAudible) {
    violations.push({
      rule: 'audio-lufs-out-of-range',
      severity: validOpts.strictLoudness ? 'error' : 'warning',
      message: nfc(
        `Integrated loudness is below -70 LUFS gating floor (${lufs.integratedLufs}), expected ${validOpts.targetLufs.toFixed(1)} +/- ${validOpts.lufsTolerance.toFixed(1)} LUFS`,
      ),
      details: {
        integratedLufs: lufs.integratedLufs,
        targetLufs: validOpts.targetLufs,
        tolerance: validOpts.lufsTolerance,
        rms,
      },
    });
  } else if (!isDigitalSilence) {
    const lufsDelta = lufs.integratedLufs - validOpts.targetLufs;
    if (Math.abs(lufsDelta) > validOpts.lufsTolerance) {
      violations.push({
        rule: 'audio-lufs-out-of-range',
        severity: validOpts.strictLoudness ? 'error' : 'warning',
        message: nfc(
          `Integrated loudness ${lufs.integratedLufs.toFixed(2)} LUFS deviates from target ${validOpts.targetLufs.toFixed(1)} +/- ${validOpts.lufsTolerance.toFixed(1)} LUFS`,
        ),
        details: {
          integratedLufs: Number(lufs.integratedLufs.toFixed(4)),
          targetLufs: validOpts.targetLufs,
          lufsTolerance: validOpts.lufsTolerance,
          deltaLu: Number(lufsDelta.toFixed(4)),
        },
      });
    }
  }

  if (Number.isFinite(lufs.truePeakDbtp)) {
    if (lufs.truePeakDbtp > validOpts.severeTruePeakDb) {
      violations.push({
        rule: 'audio-true-peak-severe',
        severity: 'error',
        message: nfc(
          `4x true peak ${lufs.truePeakDbtp.toFixed(2)} dBTP exceeds severe ceiling ${validOpts.severeTruePeakDb.toFixed(2)} dBTP`,
        ),
        details: {
          truePeakDbtp: Number(lufs.truePeakDbtp.toFixed(4)),
          severeTruePeakDb: validOpts.severeTruePeakDb,
          maxTruePeakDb: validOpts.maxTruePeakDb,
        },
      });
    } else if (lufs.truePeakDbtp > validOpts.maxTruePeakDb) {
      violations.push({
        rule: 'audio-true-peak-hot',
        severity: validOpts.strictTruePeak ? 'error' : 'warning',
        message: nfc(
          `4x true peak ${lufs.truePeakDbtp.toFixed(2)} dBTP exceeds target headroom ${validOpts.maxTruePeakDb.toFixed(2)} dBTP`,
        ),
        details: {
          truePeakDbtp: Number(lufs.truePeakDbtp.toFixed(4)),
          maxTruePeakDb: validOpts.maxTruePeakDb,
          severeTruePeakDb: validOpts.severeTruePeakDb,
        },
      });
    }
  }

  // 3. A/V Duration Sync Check
  const actualDurationSec = audio.len / audio.sampleRate;
  const expectedDurationSec = validOpts.expectedDurationSec ?? resolvedGraph?.durationSec ?? audio.explicitDurationSec ?? null;
  let avSyncDeltaSec = null;
  if (expectedDurationSec !== null && expectedDurationSec !== undefined) {
    avSyncDeltaSec = actualDurationSec - expectedDurationSec;
    if (Math.abs(avSyncDeltaSec) > validOpts.avSyncToleranceSec) {
      violations.push({
        rule: 'audio-av-sync-drift',
        severity: 'error',
        message: nfc(
          `Audio duration ${actualDurationSec.toFixed(3)}s drifts from expected ${expectedDurationSec.toFixed(3)}s by ${avSyncDeltaSec.toFixed(3)}s (tolerance +/-${validOpts.avSyncToleranceSec.toFixed(3)}s)`,
        ),
        details: {
          actualDurationSec: Number(actualDurationSec.toFixed(6)),
          expectedDurationSec: Number(expectedDurationSec.toFixed(6)),
          avSyncDeltaSec: Number(avSyncDeltaSec.toFixed(6)),
          avSyncToleranceSec: validOpts.avSyncToleranceSec,
        },
      });
    }
  }

  // 4. Optional AudioEventGraph / Timeline checks
  let graphMetrics = {};
  if (resolvedGraph) {
    const graphRes = evaluateGraphChecks(resolvedGraph, validOpts);
    violations.push(...graphRes.violations);
    graphMetrics = graphRes.metrics;
  }

  return buildReport(violations, {
    ...graphMetrics,
    integratedLufs: lufs.integratedLufs,
    ungatedLufs: lufs.ungatedLufs,
    momentaryMaxLufs: lufs.momentaryMaxLufs,
    samplePeak: maxSamplePeak,
    samplePeakDbfs: lufs.samplePeakDbfs,
    truePeak: lufs.truePeak,
    truePeakDbtp: lufs.truePeakDbtp,
    rms: Number(rms.toFixed(8)),
    nonFiniteCount,
    clippedSampleCount,
    sampleRate: audio.sampleRate,
    channels: audio.channels,
    sampleCount: audio.len,
    actualDurationSec: Number(actualDurationSec.toFixed(6)),
    expectedDurationSec: expectedDurationSec !== null ? Number(expectedDurationSec.toFixed(6)) : null,
    avSyncDeltaSec: avSyncDeltaSec !== null ? Number(avSyncDeltaSec.toFixed(6)) : null,
  });
}

export class AudioAuditor {
  constructor(defaultOpts = {}) {
    this.defaultOpts = validateAudioOptions(defaultOpts);
  }

  auditMix(buffersOrSamples, graph = null, opts = {}) {
    if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
      throw new TypeError('AudioAuditor.auditMix opts must be a plain object');
    }
    return auditAudioMix(buffersOrSamples, graph, { ...this.defaultOpts, ...(opts ?? {}) });
  }

  auditGraph(timelineOrGraph, opts = {}) {
    if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
      throw new TypeError('AudioAuditor.auditGraph opts must be a plain object');
    }
    return auditAudioGraph(timelineOrGraph, { ...this.defaultOpts, ...(opts ?? {}) });
  }

  audit(buffersOrSamples = null, graph = null, opts = {}) {
    if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
      throw new TypeError('AudioAuditor.audit opts must be a plain object');
    }
    const mergedOpts = { ...this.defaultOpts, ...(opts ?? {}) };
    if (buffersOrSamples === null && graph !== null) {
      return auditAudioGraph(graph, mergedOpts);
    }
    return auditAudioMix(buffersOrSamples, graph, mergedOpts);
  }
}

export default {
  AudioAuditor,
  auditAudioMix,
  auditAudioGraph,
};

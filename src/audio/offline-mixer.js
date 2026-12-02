/**
 * Pure-JS 48kHz Stereo Offline Audio Mixer
 * Consumes AudioEventGraph (or Timeline.toAudioEventGraph()), renders Procedural Foley,
 * SampleBank real audio cues, Voiceover tracks, and BGM (loop + fade + sidechain ducking),
 * then applies a soft-knee master limiter (ceiling <= 0.985 for zero Int16 clipping) and encodes WAV.
 */

import { clamp } from '../core/easing.js';
import { generateFoleySamples, isFoleyPreset } from './foley.js';
import { SampleBank, transformStereoBuffer } from './sample-bank.js';
import { applyMasterLimiter, encodeWav } from './wav-encoder.js';

export const DEFAULT_MIXER_CEILING = 0.985;
export const DUCK_PRE_PAD_SEC = 0.12;
export const DUCK_POST_PAD_SEC = 0.25;

function finiteOr(val, fallback) {
  return Number.isFinite(val) ? val : fallback;
}

function finitePairOr(primary, secondary, fallback) {
  if (Number.isFinite(primary)) return primary;
  if (Number.isFinite(secondary)) return secondary;
  return fallback;
}

function normalizeFadeSec(rawVal, defaultVal, spanSec) {
  if (rawVal === undefined || rawVal === null) {
    return Math.max(0, defaultVal);
  }
  if (rawVal === Infinity) {
    return Math.max(0, spanSec);
  }
  if (!Number.isFinite(rawVal) || rawVal < 0) {
    return 0;
  }
  return rawVal;
}

/**
 * Compute smooth cosine sidechain ducking multiplier at time `tSec`
 * across all active voice spans (`1.0 -> duckTo` over `[vStart - 0.12, vEnd + 0.25]`).
 */
export function computeSidechainDuckGain(tSec, duckSpans, duckTo = 0.28) {
  if (!duckSpans || duckSpans.length === 0) return 1.0;
  const targetDuck = clamp(Number.isFinite(duckTo) ? duckTo : 0.28, 0, 1);
  let gain = 1.0;

  for (let i = 0; i < duckSpans.length; i++) {
    const span = duckSpans[i];
    const vStart = span.start;
    const vEnd = span.end;
    const rampInStart = vStart - DUCK_PRE_PAD_SEC;
    const rampOutEnd = vEnd + DUCK_POST_PAD_SEC;

    if (tSec <= rampInStart || tSec >= rampOutEnd) {
      continue;
    }

    let g;
    if (tSec < vStart) {
      const u = clamp((tSec - rampInStart) / DUCK_PRE_PAD_SEC, 0, 1);
      g = targetDuck + (1 - targetDuck) * 0.5 * (1 + Math.cos(Math.PI * u));
    } else if (tSec <= vEnd) {
      g = targetDuck;
    } else {
      const u = clamp((tSec - vEnd) / DUCK_POST_PAD_SEC, 0, 1);
      g = targetDuck + (1 - targetDuck) * 0.5 * (1 - Math.cos(Math.PI * u));
    }

    if (g < gain) gain = g;
  }

  return gain;
}

function accumulateStereo(mixLeft, mixRight, srcLeft, srcRight, startIdx) {
  const totalSamples = mixLeft.length;
  const len = Math.min(srcLeft.length, srcRight.length);
  const start = Math.max(0, startIdx);
  const srcStart = startIdx < 0 ? -startIdx : 0;

  for (let i = srcStart; i < len; i++) {
    const dst = start + (i - srcStart);
    if (dst >= totalSamples) break;
    const l = srcLeft[i];
    const r = srcRight[i];
    mixLeft[dst] += Number.isFinite(l) ? l : 0;
    mixRight[dst] += Number.isFinite(r) ? r : 0;
  }
}

export class OfflineMixer {
  constructor(opts = {}) {
    this.sampleRate = Math.round(opts.sampleRate ?? 48000);
    this.sampleBank =
      opts.sampleBank instanceof SampleBank
        ? opts.sampleBank
        : new SampleBank({ sampleRate: this.sampleRate, baseDir: opts.baseDir ?? null });
    this.limiterThreshold = opts.limiterThreshold ?? 0.85;
    this.ceiling = Math.min(DEFAULT_MIXER_CEILING, opts.ceiling ?? DEFAULT_MIXER_CEILING);
  }

  async _resolveBufferForSample(pathOrId, inlinePcm, sampleRate) {
    if (inlinePcm && inlinePcm.left) {
      return {
        left: inlinePcm.left,
        right: inlinePcm.right ?? inlinePcm.left,
        sampleRate: inlinePcm.sampleRate ?? sampleRate,
      };
    }
    return this.sampleBank.loadSample(pathOrId);
  }

  async mix(graphOrTimeline, opts = {}) {
    const graph =
      typeof graphOrTimeline?.toAudioEventGraph === 'function'
        ? graphOrTimeline.toAudioEventGraph()
        : graphOrTimeline;

    if (!graph || typeof graph !== 'object') {
      throw new TypeError('OfflineMixer.mix requires an AudioEventGraph or Timeline');
    }

    const sampleRate = Math.round(opts.sampleRate ?? graph.sampleRate ?? this.sampleRate);
    const rawDuration = opts.durationSec ?? graph.durationSec ?? 1;
    if (!Number.isFinite(rawDuration) || rawDuration <= 0) {
      throw new RangeError(`OfflineMixer.mix requires positive durationSec, got ${rawDuration}`);
    }

    const totalSamples = Math.max(1, Math.round(rawDuration * sampleRate));
    const exactDurationSec = totalSamples / sampleRate;
    const mixLeft = new Float32Array(totalSamples);
    const mixRight = new Float32Array(totalSamples);

    // 1. Mix SFX Events (sorted deterministically by time, preserving original order on ties)
    const rawSfx = Array.isArray(graph.sfxEvents) ? graph.sfxEvents : [];
    const sortedSfx = rawSfx
      .map((ev, idx) => ({ ev, idx }))
      .filter(({ ev }) => ev && Number.isFinite(ev.time) && ev.time >= 0)
      .sort((a, b) => (a.ev.time - b.ev.time) || (a.idx - b.idx));

    for (const { ev } of sortedSfx) {
      const startIdx = Math.round(ev.time * sampleRate);
      if (startIdx >= totalSamples) continue;

      const volume = finitePairOr(ev.volume, ev.gain, 0.75);
      const pitch = finiteOr(ev.pitch, 1.0);
      const pan = finiteOr(ev.pan, 0);
      const seed = finiteOr(ev.seed, 1);

      let rendered;
      if (ev.sampleId !== undefined && ev.sampleId !== null && ev.sampleId !== '') {
        const rawSample = await this.sampleBank.loadSample(ev.sampleId);
        rendered = transformStereoBuffer(rawSample, {
          pitch,
          volume,
          pan,
          targetSampleRate: sampleRate,
        });
      } else if (ev.preset === 'sample') {
        throw new Error('SFX event with preset="sample" requires a non-empty sampleId');
      } else if (isFoleyPreset(ev.preset)) {
        rendered = generateFoleySamples({
          preset: ev.preset,
          sampleRate,
          pitch,
          volume,
          pan,
          seed,
          duration: ev.duration,
        });
      } else if (ev.preset && this.sampleBank.has(ev.preset)) {
        const rawSample = await this.sampleBank.loadSample(ev.preset);
        rendered = transformStereoBuffer(rawSample, {
          pitch,
          volume,
          pan,
          targetSampleRate: sampleRate,
        });
      } else {
        throw new Error(`Unknown SFX preset or missing sampleId: ${String(ev.preset)}`);
      }

      accumulateStereo(mixLeft, mixRight, rendered.left, rendered.right, startIdx);
    }

    // 2. Mix Voice Tracks & Record Exact Ducking Spans
    const voiceTracks = Array.isArray(graph.voiceTracks) ? graph.voiceTracks : [];
    const duckSpans = [];

    for (const track of voiceTracks) {
      if (!track || !Number.isFinite(track.time) || track.time < 0) continue;
      const srcPath = track.audioPath ?? track.adapterResult?.audioPath ?? track.src;
      const inlinePcm = track.pcm ?? track.adapterResult?.pcm;
      if (!srcPath && !inlinePcm) continue;

      const rawVoice = await this._resolveBufferForSample(srcPath, inlinePcm, sampleRate);
      const renderedVoice = transformStereoBuffer(rawVoice, {
        pitch: finiteOr(track.pitch, 1.0),
        volume: finitePairOr(track.volume, track.gain, 1.0),
        pan: finiteOr(track.pan, 0),
        targetSampleRate: sampleRate,
      });

      const rawVoiceDuration = Number.isFinite(track.durationSec)
        ? track.durationSec
        : Number.isFinite(track.adapterResult?.durationSec)
          ? track.adapterResult.durationSec
          : renderedVoice.left.length / sampleRate;
      const voiceDuration = Number.isFinite(rawVoiceDuration) ? Math.max(0, rawVoiceDuration) : 0;

      const vStart = Math.max(0, track.time);
      const vEnd = vStart + voiceDuration;
      if (vEnd > vStart) {
        duckSpans.push({ start: vStart, end: vEnd });
      }

      const startIdx = Math.round(vStart * sampleRate);
      if (startIdx < totalSamples) {
        accumulateStereo(mixLeft, mixRight, renderedVoice.left, renderedVoice.right, startIdx);
      }
    }

    // 3. Mix BGM Tracks (Loop tiling, Fades clamped to span, Smooth Sidechain Ducking)
    const bgmTracks = Array.isArray(graph.bgmTracks) ? graph.bgmTracks : [];

    for (const bgm of bgmTracks) {
      if (!bgm) continue;
      const srcPath = bgm.audioPath ?? bgm.src;
      const inlinePcm = bgm.pcm;
      if (!srcPath && !inlinePcm) {
        throw new Error('BGM track requires audioPath or pcm');
      }

      const rawBgm = await this._resolveBufferForSample(srcPath, inlinePcm, sampleRate);
      const resampledBgm =
        rawBgm.sampleRate !== sampleRate
          ? transformStereoBuffer(rawBgm, { targetSampleRate: sampleRate })
          : rawBgm;

      const bgmLen = resampledBgm.left.length;
      if (bgmLen === 0) continue;

      const rawBgmStart = finitePairOr(bgm.time, bgm.start, 0);
      const bgmStart = Math.max(0, rawBgmStart);
      const loop = bgm.loop ?? true;
      const maxEndSec = loop
        ? exactDurationSec
        : Math.min(exactDurationSec, bgmStart + bgmLen / sampleRate);
      const bgmEnd =
        bgm.end !== undefined && bgm.end !== null && Number.isFinite(bgm.end)
          ? Math.min(maxEndSec, bgm.end)
          : maxEndSec;

      if (!Number.isFinite(bgmStart) || !Number.isFinite(bgmEnd) || bgmEnd <= bgmStart) {
        continue;
      }

      const startIdx = Math.max(0, Math.round(bgmStart * sampleRate));
      const endIdx = Math.min(totalSamples, Math.round(bgmEnd * sampleRate));
      if (endIdx <= startIdx) continue;

      const spanSec = (endIdx - startIdx) / sampleRate;
      let fadeInSec = normalizeFadeSec(bgm.fadeIn, 1.5, spanSec);
      let fadeOutSec = normalizeFadeSec(bgm.fadeOut, 2.0, spanSec);
      if (fadeInSec + fadeOutSec > spanSec && fadeInSec + fadeOutSec > 0) {
        const scale = spanSec / (fadeInSec + fadeOutSec);
        fadeInSec *= scale;
        fadeOutSec *= scale;
      }

      const fadeInSamples = Math.round(fadeInSec * sampleRate);
      const fadeOutSamples = Math.round(fadeOutSec * sampleRate);
      const baseVolume = clamp(finitePairOr(bgm.volume, bgm.gain, 0.14), 0, 2.0);
      const duckTo = clamp(finiteOr(bgm.duckTo, 0.28), 0, 1.0);

      for (let i = startIdx; i < endIdx; i++) {
        const relIdx = i - startIdx;
        const srcIdx = loop ? relIdx % bgmLen : relIdx;
        if (srcIdx >= bgmLen) break;

        let fadeGain = 1.0;
        if (fadeInSamples > 0 && relIdx < fadeInSamples) {
          fadeGain *= relIdx / fadeInSamples;
        }
        const remainIdx = endIdx - 1 - i;
        if (fadeOutSamples > 0 && remainIdx < fadeOutSamples) {
          fadeGain *= remainIdx / fadeOutSamples;
        }

        const tSec = i / sampleRate;
        const duckGain = computeSidechainDuckGain(tSec, duckSpans, duckTo);
        const g = baseVolume * fadeGain * duckGain;
        if (!Number.isFinite(g) || g === 0) continue;

        const rawL = resampledBgm.left[srcIdx];
        const rawR = resampledBgm.right[srcIdx];
        const l = Number.isFinite(rawL) ? rawL * g : 0;
        const r = Number.isFinite(rawR) ? rawR * g : 0;
        mixLeft[i] += Number.isFinite(l) ? l : 0;
        mixRight[i] += Number.isFinite(r) ? r : 0;
      }
    }

    // 4. Master Soft Limiter (ceiling <= 0.985 guarantees zero Int16 32767/-32768 clipping)
    const threshold = opts.limiterThreshold ?? this.limiterThreshold;
    const ceiling = Math.min(DEFAULT_MIXER_CEILING, opts.ceiling ?? this.ceiling);

    applyMasterLimiter(
      { left: mixLeft, right: mixRight, sampleRate },
      { threshold, ceiling, inPlace: true }
    );

    const wavBytes = encodeWav(
      { left: mixLeft, right: mixRight, sampleRate },
      { sampleRate, threshold, ceiling, applyLimiter: false }
    );

    let writtenPath = null;
    if (opts.outputPath) {
      const fs = await import('node:fs/promises');
      const path = await import('node:path');
      writtenPath = path.resolve(opts.outputPath);
      await fs.mkdir(path.dirname(writtenPath), { recursive: true });
      await fs.writeFile(writtenPath, wavBytes);
    }

    return {
      left: mixLeft,
      right: mixRight,
      sampleRate,
      channels: 2,
      durationSec: exactDurationSec,
      wavBytes,
      outputPath: writtenPath,
    };
  }
}

export async function mixAudioGraph(graphOrTimeline, opts = {}) {
  const mixer = new OfflineMixer(opts);
  return mixer.mix(graphOrTimeline, opts);
}

/**
 * Bridge exposing ctx.audio.{addSfx, addVoiceover, addVoice, addBgm, toAudioEventGraph}
 * backed directly by a Timeline instance so Composition.setup(props, { audio })
 * works seamlessly without modifying src/core/composition.js.
 */
export function createTimelineAudioBridge(timeline) {
  if (!timeline || typeof timeline.toAudioEventGraph !== 'function') {
    throw new TypeError('createTimelineAudioBridge requires a Timeline instance');
  }

  return {
    addSfx(cue, time) {
      const resolvedTime =
        time !== undefined
          ? time
          : cue && typeof cue === 'object' && cue.time !== undefined
            ? cue.time
            : timeline.cursor;
      timeline.sfx(cue, resolvedTime);
      return this;
    },
    addVoiceover(track) {
      if (track) timeline.addVoice(track);
      return this;
    },
    addVoice(track) {
      if (track) timeline.addVoice(track);
      return this;
    },
    addBgm(track) {
      if (track) timeline.addBgm(track);
      return this;
    },
    toAudioEventGraph() {
      return timeline.toAudioEventGraph();
    },
  };
}

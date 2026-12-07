/**
 * Pure-JS 48kHz Stereo Offline Audio Mixer
 * Consumes AudioEventGraph (or Timeline.toAudioEventGraph()), renders Procedural Foley,
 * SampleBank real audio cues, Voiceover tracks, and BGM (loop + fade + sidechain ducking),
 * then applies a soft-knee master limiter (ceiling <= 0.985 for zero Int16 clipping) and encodes WAV.
 */

import { clamp } from '../core/easing.js';
import { generateAmbientScoreSamples } from './ambient-score.js';
import { generateFoleySamples, isFoleyPreset } from './foley.js';
import {
  DEFAULT_TRUE_PEAK_DB,
  applyTruePeakLimiter,
  masterAudioBuffer,
} from './loudness.js';
import {
  REVERB_PRESETS,
  REVERB_PRESET_CONFIGS,
  convolveStereo,
  generateImpulseResponse,
} from './reverb.js';
import { SampleBank, transformStereoBuffer } from './sample-bank.js';
import { resolveEventSpatialPan } from './spatial.js';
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

function accumulateStereo(mixLeft, mixRight, srcLeft, srcRight, startIdx, scale = 1.0) {
  const totalSamples = mixLeft.length;
  const len = Math.min(srcLeft.length, srcRight.length);
  const start = Math.max(0, startIdx);
  const srcStart = startIdx < 0 ? -startIdx : 0;

  for (let i = srcStart; i < len; i++) {
    const dst = start + (i - srcStart);
    if (dst >= totalSamples) break;
    const l = srcLeft[i];
    const r = srcRight[i];
    mixLeft[dst] += Number.isFinite(l) ? l * scale : 0;
    mixRight[dst] += Number.isFinite(r) ? r * scale : 0;
  }
}

function normalizeMasteringOption(mastering) {
  if (!mastering) return false;
  if (mastering === true) return {};
  if (typeof mastering === 'object' && !Array.isArray(mastering)) {
    return { ...mastering };
  }
  throw new TypeError(`OfflineMixer mastering option must be a boolean or options object, got ${typeof mastering}`);
}

function normalizePeakSafeOption(peakSafe, fallback = true) {
  if (peakSafe === undefined) return fallback;
  if (typeof peakSafe !== 'boolean') {
    throw new TypeError(`OfflineMixer peakSafe option must be a boolean, got ${typeof peakSafe}`);
  }
  return peakSafe;
}

function normalizeSampleRate(rawSampleRate, fallback, label) {
  const value = rawSampleRate === undefined ? fallback : rawSampleRate;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} sampleRate must be a positive finite number, got ${value}`);
  }
  const rounded = Math.round(value);
  if (!Number.isFinite(rounded) || rounded <= 0) {
    throw new RangeError(`${label} sampleRate must be a positive finite number, got ${value}`);
  }
  return rounded;
}

function normalizeReverbConfig(rawReverb, hasEventSend) {
  if (rawReverb === undefined || rawReverb === null) {
    return hasEventSend ? { preset: 'room' } : null;
  }
  if (typeof rawReverb === 'string') {
    const preset = rawReverb.trim();
    if (!REVERB_PRESETS.includes(preset)) {
      throw new RangeError(`Unknown reverb preset: ${rawReverb}`);
    }
    return { preset };
  }
  if (typeof rawReverb === 'object' && !Array.isArray(rawReverb)) {
    const preset = rawReverb.preset ?? 'room';
    if (typeof preset !== 'string' || !REVERB_PRESETS.includes(preset)) {
      throw new RangeError(`Unknown reverb preset: ${preset}`);
    }
    return { ...rawReverb, preset };
  }
  throw new TypeError(`Reverb config must be a preset string or object, got ${typeof rawReverb}`);
}

function hasPositiveSend(items) {
  if (!Array.isArray(items)) return false;
  for (const item of items) {
    if (item && Number.isFinite(item.reverb) && item.reverb > 0) {
      return true;
    }
  }
  return false;
}

export class OfflineMixer {
  constructor(opts = {}) {
    this.sampleRate = normalizeSampleRate(opts.sampleRate, 48000, 'OfflineMixer');
    this.sampleBank =
      opts.sampleBank instanceof SampleBank
        ? opts.sampleBank
        : new SampleBank({ sampleRate: this.sampleRate, baseDir: opts.baseDir ?? null });
    this.limiterThreshold = opts.limiterThreshold ?? 0.85;
    this.ceiling = Math.min(DEFAULT_MIXER_CEILING, opts.ceiling ?? DEFAULT_MIXER_CEILING);
    this.mastering = normalizeMasteringOption(opts.mastering ?? false);
    this.peakSafe = normalizePeakSafeOption(opts.peakSafe, true);
    this.reverb = opts.reverb !== undefined ? normalizeReverbConfig(opts.reverb, false) : null;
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

    const rawSampleRate = opts.sampleRate !== undefined
      ? opts.sampleRate
      : graph.sampleRate !== undefined
        ? graph.sampleRate
        : this.sampleRate;
    const sampleRate = normalizeSampleRate(rawSampleRate, this.sampleRate, 'OfflineMixer.mix');
    const masteringCfg =
      opts.mastering !== undefined ? normalizeMasteringOption(opts.mastering) : this.mastering;
    const peakSafe =
      opts.peakSafe !== undefined ? normalizePeakSafeOption(opts.peakSafe, true) : this.peakSafe;
    const rawDuration = opts.durationSec ?? graph.durationSec ?? 1;
    if (!Number.isFinite(rawDuration) || rawDuration <= 0) {
      throw new RangeError(`OfflineMixer.mix requires positive durationSec, got ${rawDuration}`);
    }

    const totalSamples = Math.max(1, Math.round(rawDuration * sampleRate));
    const exactDurationSec = totalSamples / sampleRate;
    const mixLeft = new Float32Array(totalSamples);
    const mixRight = new Float32Array(totalSamples);

    const rawSfx = Array.isArray(graph.sfxEvents) ? graph.sfxEvents : [];
    const voiceTracks = Array.isArray(graph.voiceTracks) ? graph.voiceTracks : [];
    const bgmTracks = Array.isArray(graph.bgmTracks) ? graph.bgmTracks : [];
    const ambientScores = Array.isArray(graph.ambientScores) ? graph.ambientScores : [];

    const hasEventSend =
      hasPositiveSend(rawSfx)
      || hasPositiveSend(voiceTracks)
      || hasPositiveSend(bgmTracks)
      || hasPositiveSend(ambientScores);
    const rawReverbInput =
      opts.reverb !== undefined
        ? opts.reverb
        : graph.reverb !== undefined
          ? graph.reverb
          : this.reverb;
    const reverbConfig = normalizeReverbConfig(rawReverbInput, hasEventSend);

    let reverbIr = null;
    let reverbDryGain = 1.0;
    let reverbWetGain = 0;
    let reverbActive = false;
    let hasGraphReverb = false;

    if (reverbConfig) {
      const cfg = REVERB_PRESET_CONFIGS[reverbConfig.preset];
      reverbDryGain = reverbConfig.dry !== undefined ? reverbConfig.dry : 1.0;
      reverbWetGain = reverbConfig.wet !== undefined ? reverbConfig.wet : cfg.defaultWet;
      if (!Number.isFinite(reverbDryGain) || reverbDryGain < 0) {
        throw new RangeError(`Invalid reverb dry gain: ${reverbDryGain}`);
      }
      if (!Number.isFinite(reverbWetGain) || reverbWetGain < 0) {
        throw new RangeError(`Invalid reverb wet gain: ${reverbWetGain}`);
      }
      if (reverbConfig.preset !== 'none') {
        hasGraphReverb = true;
        reverbIr = generateImpulseResponse({ ...reverbConfig, sampleRate });
        reverbActive = reverbIr.durationSec > 0 && reverbWetGain > 0;
      }
    }

    const sendLeft = reverbActive ? new Float32Array(totalSamples) : null;
    const sendRight = reverbActive ? new Float32Array(totalSamples) : null;

    // 1. Mix SFX Events (sorted deterministically by time, preserving original order on ties)
    const sortedSfx = rawSfx
      .map((ev, idx) => ({ ev, idx }))
      .filter(({ ev }) => ev && Number.isFinite(ev.time) && ev.time >= 0)
      .sort((a, b) => (a.ev.time - b.ev.time) || (a.idx - b.idx));

    const spatialOpts = {
      ...(opts.width !== undefined ? { width: opts.width } : graph.width !== undefined ? { width: graph.width } : {}),
      ...(opts.height !== undefined ? { height: opts.height } : graph.height !== undefined ? { height: graph.height } : {}),
    };
    const spatialCam = opts.camera ?? graph.camera ?? null;

    for (const { ev } of sortedSfx) {
      const startIdx = Math.round(ev.time * sampleRate);
      if (startIdx >= totalSamples) continue;

      const volume = finitePairOr(ev.volume, ev.gain, 0.75);
      const pitch = finiteOr(ev.pitch, 1.0);
      const pan = (ev._explicitPan === false && Number.isFinite(ev._resolvedPan))
        ? clamp(ev._resolvedPan, -1, 1)
        : resolveEventSpatialPan(ev, spatialCam, spatialOpts);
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
          duration: ev.sfxDuration ?? ev.duration,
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
      if (reverbActive) {
        const sfxSend = clamp(finiteOr(ev.reverb, hasGraphReverb ? 1.0 : 0.0), 0, 1);
        if (sfxSend > 0) {
          accumulateStereo(sendLeft, sendRight, rendered.left, rendered.right, startIdx, sfxSend);
        }
      }
    }

    // 2. Mix Voice Tracks & Record Exact Ducking Spans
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

      const rawVoiceDuration =
        Number.isFinite(track.durationSec) && track.durationSec > 0
          ? track.durationSec
          : Number.isFinite(track.adapterResult?.durationSec) && track.adapterResult.durationSec > 0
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
        if (reverbActive) {
          const voiceSend = clamp(finiteOr(track.reverb, 0.0), 0, 1);
          if (voiceSend > 0) {
            accumulateStereo(sendLeft, sendRight, renderedVoice.left, renderedVoice.right, startIdx, voiceSend);
          }
        }
      }
    }

    // 3. Mix BGM Tracks (Loop tiling, Fades clamped to span, Smooth Sidechain Ducking)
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
      const bgmSend = reverbActive ? clamp(finiteOr(bgm.reverb, 0.0), 0, 1) : 0;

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
        const fl = Number.isFinite(l) ? l : 0;
        const fr = Number.isFinite(r) ? r : 0;
        mixLeft[i] += fl;
        mixRight[i] += fr;
        if (bgmSend > 0) {
          sendLeft[i] += fl * bgmSend;
          sendRight[i] += fr * bgmSend;
        }
      }
    }

    // 3.1. Mix Procedural AmbientScore Tracks (Deterministic PCM, Fades, Sidechain Ducking)
    for (const score of ambientScores) {
      if (!score || typeof score !== 'object') continue;
      const rawScoreStart = finitePairOr(score.time, score.start, 0);
      const scStart = Math.max(0, rawScoreStart);
      const loop = Boolean(score.loop ?? false);

      let resampledScore;
      if (score.pcm && score.pcm.left) {
        const rawPcm = {
          left: score.pcm.left,
          right: score.pcm.right ?? score.pcm.left,
          sampleRate: score.pcm.sampleRate ?? sampleRate,
        };
        resampledScore =
          rawPcm.sampleRate !== sampleRate
            ? transformStereoBuffer(rawPcm, { targetSampleRate: sampleRate })
            : rawPcm;
      } else {
        const recipeBase =
          score.recipe && typeof score.recipe === 'object' ? { ...score.recipe } : { ...score };
        if (score.preset !== undefined && recipeBase.preset === undefined) {
          recipeBase.preset = score.preset;
        }
        if (score.seed !== undefined && recipeBase.seed === undefined) {
          recipeBase.seed = score.seed;
        }
        const explicitEnd =
          score.end !== undefined && score.end !== null && Number.isFinite(score.end)
            ? score.end
            : null;
        const synthDuration =
          Number.isFinite(score.durationSec) && score.durationSec > 0
            ? score.durationSec
            : Number.isFinite(recipeBase.durationSec) && recipeBase.durationSec > 0
              ? recipeBase.durationSec
              : Math.max(0.1, (explicitEnd ?? exactDurationSec) - scStart);
        resampledScore = generateAmbientScoreSamples({
          ...recipeBase,
          durationSec: synthDuration,
          sampleRate,
        });
      }

      const scLen = resampledScore.left.length;
      if (scLen === 0) continue;

      const maxEndSec = loop
        ? exactDurationSec
        : Math.min(exactDurationSec, scStart + scLen / sampleRate);
      const scEnd =
        score.end !== undefined && score.end !== null && Number.isFinite(score.end)
          ? Math.min(maxEndSec, score.end)
          : maxEndSec;

      if (!Number.isFinite(scStart) || !Number.isFinite(scEnd) || scEnd <= scStart) {
        continue;
      }

      const startIdx = Math.max(0, Math.round(scStart * sampleRate));
      const endIdx = Math.min(totalSamples, Math.round(scEnd * sampleRate));
      if (endIdx <= startIdx) continue;

      const spanSec = (endIdx - startIdx) / sampleRate;
      let fadeInSec = normalizeFadeSec(score.fadeIn, 1.5, spanSec);
      let fadeOutSec = normalizeFadeSec(score.fadeOut, 2.0, spanSec);
      if (fadeInSec + fadeOutSec > spanSec && fadeInSec + fadeOutSec > 0) {
        const scale = spanSec / (fadeInSec + fadeOutSec);
        fadeInSec *= scale;
        fadeOutSec *= scale;
      }

      const fadeInSamples = Math.round(fadeInSec * sampleRate);
      const fadeOutSamples = Math.round(fadeOutSec * sampleRate);
      const baseVolume = clamp(finitePairOr(score.volume, score.gain, 0.16), 0, 2.0);
      const duckTo = clamp(finiteOr(score.duckTo, 0.28), 0, 1.0);
      const scSend = reverbActive ? clamp(finiteOr(score.reverb, 0.0), 0, 1) : 0;

      for (let i = startIdx; i < endIdx; i++) {
        const relIdx = i - startIdx;
        const srcIdx = loop ? relIdx % scLen : relIdx;
        if (srcIdx >= scLen) break;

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

        const rawL = resampledScore.left[srcIdx];
        const rawR = resampledScore.right[srcIdx];
        const fl = Number.isFinite(rawL) ? rawL * g : 0;
        const fr = Number.isFinite(rawR) ? rawR * g : 0;
        mixLeft[i] += fl;
        mixRight[i] += fr;
        if (scSend > 0) {
          sendLeft[i] += fl * scSend;
          sendRight[i] += fr * scSend;
        }
      }
    }

    // 3.5. Deterministic Convolution Reverb Send/Return Bus
    if (reverbActive) {
      const wetBuf = convolveStereo({ left: sendLeft, right: sendRight, sampleRate }, reverbIr, {
        preserveTail: false,
      });
      for (let i = 0; i < totalSamples; i++) {
        mixLeft[i] = mixLeft[i] * reverbDryGain + wetBuf.left[i] * reverbWetGain;
        mixRight[i] = mixRight[i] * reverbDryGain + wetBuf.right[i] * reverbWetGain;
      }
    } else if (reverbConfig && reverbDryGain !== 1.0) {
      for (let i = 0; i < totalSamples; i++) {
        mixLeft[i] *= reverbDryGain;
        mixRight[i] *= reverbDryGain;
      }
    }

    // 4. Broadcast Loudness Mastering (if enabled), 4x True-Peak Safety (default), OR Legacy Sample Limiter (peakSafe: false)
    const threshold = opts.limiterThreshold ?? this.limiterThreshold;
    const ceiling = Math.min(DEFAULT_MIXER_CEILING, opts.ceiling ?? this.ceiling);

    let loudnessReport = null;
    let wavBytes;

    if (masteringCfg) {
      const mastered = masterAudioBuffer(
        { left: mixLeft, right: mixRight, sampleRate },
        { ...masteringCfg, inPlace: true }
      );
      loudnessReport = {
        appliedGainDb: mastered.appliedGainDb,
        before: mastered.before,
        after: mastered.after,
      };
      wavBytes = encodeWav(
        { left: mixLeft, right: mixRight, sampleRate },
        { sampleRate, applyLimiter: false }
      );
    } else if (peakSafe) {
      if (ceiling < 0.89125) {
        applyMasterLimiter(
          { left: mixLeft, right: mixRight, sampleRate },
          { threshold: Math.min(threshold, ceiling * 0.99), ceiling, inPlace: true }
        );
      }
      applyTruePeakLimiter(
        { left: mixLeft, right: mixRight, sampleRate },
        { truePeakDb: DEFAULT_TRUE_PEAK_DB, inPlace: true }
      );
      wavBytes = encodeWav(
        { left: mixLeft, right: mixRight, sampleRate },
        { sampleRate, applyLimiter: false }
      );
    } else {
      applyMasterLimiter(
        { left: mixLeft, right: mixRight, sampleRate },
        { threshold, ceiling, inPlace: true }
      );
      wavBytes = encodeWav(
        { left: mixLeft, right: mixRight, sampleRate },
        { sampleRate, threshold, ceiling, applyLimiter: false }
      );
    }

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
      loudness: loudnessReport,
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
    addAmbientScore(scoreOrRecipe, opts) {
      if (scoreOrRecipe) timeline.addAmbientScore(scoreOrRecipe, opts);
      return this;
    },
    setReverb(config) {
      timeline.setReverb(config);
      return this;
    },
    toAudioEventGraph() {
      return timeline.toAudioEventGraph();
    },
  };
}

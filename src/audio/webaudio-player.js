/**
 * Browser Studio Live WebAudio Scheduler & Scrub Auditioner
 * Pure ESM, ZERO node:* imports, safe to import in Node without window/AudioContext globals.
 * Consumes the exact same AudioEventGraph and generateFoleySamples() PCM math as OfflineMixer.
 */

import { clamp } from '../core/easing.js';
import { generateAmbientScoreSamples } from './ambient-score.js';
import { generateFoleySamples, isFoleyPreset, resolveFoleyPreset } from './foley.js';
import {
  DEFAULT_TARGET_LUFS,
  DEFAULT_TRUE_PEAK_DB,
  measureLoudnessLufs,
} from './loudness.js';
import {
  REVERB_PRESETS,
  REVERB_PRESET_CONFIGS,
  convolveStereo,
  generateImpulseResponse,
} from './reverb.js';
import { SampleBank, transformStereoBuffer } from './sample-bank.js';
import { resolveEventSpatialPan } from './spatial.js';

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

function populateAudioBuffer(ctx, stereo) {
  const sr = stereo.sampleRate ?? ctx.sampleRate ?? 48000;
  const len = Math.max(1, stereo.left.length);
  const buf = ctx.createBuffer(2, len, sr);
  if (typeof buf.copyToChannel === 'function') {
    buf.copyToChannel(stereo.left, 0);
    buf.copyToChannel(stereo.right ?? stereo.left, 1);
  } else {
    buf.getChannelData(0).set(stereo.left);
    buf.getChannelData(1).set(stereo.right ?? stereo.left);
  }
  return buf;
}

function foleyCacheKey(ev, sampleRate, resolvedPan) {
  const preset = resolveFoleyPreset(ev.preset) ?? ev.preset;
  const pitch = finiteOr(ev.pitch, 1.0);
  const volume = finitePairOr(ev.volume, ev.gain, 0.75);
  const pan = resolvedPan !== undefined ? resolvedPan : finiteOr(ev.pan, 0);
  const seed = finiteOr(ev.seed, 1);
  const dur = ev.duration ?? 'default';
  return `foley:${preset}:${sampleRate}:${pitch}:${volume}:${pan}:${seed}:${dur}`;
}

function normalizePlayerReverbConfig(rawReverb, hasEventSend) {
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

function normalizeLimiterOption(rawLimiter) {
  if (rawLimiter === undefined || rawLimiter === null || rawLimiter === true) {
    return { enabled: true, softKnee: false, knee: 0.0, ratio: 20, attack: 0.001, release: 0.05 };
  }
  if (rawLimiter === false) {
    return { enabled: false, softKnee: false, knee: 0.0, ratio: 20, attack: 0.001, release: 0.05 };
  }
  if (typeof rawLimiter === 'object' && !Array.isArray(rawLimiter)) {
    const checkFiniteOpt = (name, val) => {
      if (val !== undefined && (typeof val !== 'number' || !Number.isFinite(val))) {
        throw new RangeError(`WebAudioPlayer limiter.${name} must be a finite number, got ${val}`);
      }
    };
    checkFiniteOpt('knee', rawLimiter.knee);
    checkFiniteOpt('ratio', rawLimiter.ratio);
    checkFiniteOpt('attack', rawLimiter.attack);
    checkFiniteOpt('release', rawLimiter.release);
    const softKnee = Boolean(rawLimiter.softKnee ?? false);
    const knee = rawLimiter.knee !== undefined ? clamp(rawLimiter.knee, 0, 40) : (softKnee ? 3.0 : 0.0);
    const ratio = rawLimiter.ratio !== undefined ? clamp(rawLimiter.ratio, 1, 20) : 20;
    const attack = rawLimiter.attack !== undefined ? clamp(rawLimiter.attack, 0, 1) : 0.001;
    const release = rawLimiter.release !== undefined ? clamp(rawLimiter.release, 0.005, 1) : 0.05;
    const enabled = rawLimiter.enabled !== undefined ? Boolean(rawLimiter.enabled) : true;
    return { enabled, softKnee, knee, ratio, attack, release };
  }
  throw new TypeError(`WebAudioPlayer limiter option must be a boolean or object, got ${typeof rawLimiter}`);
}

export class WebAudioPlayer {
  constructor(opts = {}) {
    const targetLufs = opts.targetLufs !== undefined ? opts.targetLufs : DEFAULT_TARGET_LUFS;
    if (typeof targetLufs !== 'number' || !Number.isFinite(targetLufs) || targetLufs < -60 || targetLufs > 0) {
      throw new RangeError(`WebAudioPlayer targetLufs must be a finite number in [-60, 0], got ${targetLufs}`);
    }
    const truePeakDb = opts.truePeakDb !== undefined ? opts.truePeakDb : DEFAULT_TRUE_PEAK_DB;
    if (typeof truePeakDb !== 'number' || !Number.isFinite(truePeakDb) || truePeakDb < -20 || truePeakDb > 0) {
      throw new RangeError(`WebAudioPlayer truePeakDb must be a finite number in [-20, 0], got ${truePeakDb}`);
    }

    this.ctx = opts.audioContext ?? null;
    this._ownsContext = false;
    this.sampleBank =
      opts.sampleBank instanceof SampleBank
        ? opts.sampleBank
        : new SampleBank({
            sampleRate: opts.sampleRate ?? 48000,
            audioContext: this.ctx,
            fetchFn: opts.fetchFn,
          });
    this.fps = Number.isFinite(opts.fps) && opts.fps > 0 ? opts.fps : 60;
    this.lookaheadSec =
      Number.isFinite(opts.lookaheadSec) && opts.lookaheadSec >= 0 ? opts.lookaheadSec : 0.15;
    this.scheduleIntervalMs =
      Number.isFinite(opts.scheduleIntervalMs) && opts.scheduleIntervalMs > 0
        ? opts.scheduleIntervalMs
        : 25;

    this.masterVolume = clamp(finiteOr(opts.masterVolume, 1.0), 0, 2.0);
    this.muted = Boolean(opts.muted ?? false);
    this.masterGain = null;

    this.masteringPreview = opts.masteringPreview !== undefined ? Boolean(opts.masteringPreview) : true;
    this.targetLufs = targetLufs;
    this.truePeakDb = truePeakDb;
    this._limiterConfig = normalizeLimiterOption(opts.limiter);
    this._preMasterGain = null;
    this._limiterNode = null;
    this._ceilingGain = null;
    this._measuredLufs = -Infinity;
    this._makeupLinearGain = 1.0;
    this._makeupGainDb = 0;

    this._reverbConfig = null;
    this._reverbIr = null;
    this._reverbDryGain = 1.0;
    this._reverbWetGain = 0;
    this._hasGraphReverb = false;
    this._usedFallbackReverb = false;
    this._dryBus = null;
    this._sendBus = null;
    this._wetBus = null;
    this._reverbConvolver = null;

    this.durationSec = 0;
    this._foleyBuffers = new Map();
    this._sampleBuffers = new Map();
    this._sfxSchedule = [];
    this._voiceSchedule = [];
    this._bgmSchedule = [];
    this._duckSpans = [];

    this._activeSources = new Set();
    this._timerId = null;
    this._isPlaying = false;
    this._playStartCtxTime = 0;
    this._playStartOffsetSec = 0;
    this._scheduleCursorSec = 0;
    this._pausedAtSec = 0;
  }

  get isPlaying() {
    return this._isPlaying;
  }

  _getOutputInputNode() {
    return this._preMasterGain ?? this.masterGain;
  }

  _applyMasteringNodes() {
    const linearGain = this.masteringPreview ? this._makeupLinearGain : 1.0;
    if (this._preMasterGain && this._preMasterGain.gain) {
      this._preMasterGain.gain.value = linearGain;
    }
    const active = Boolean(this.masteringPreview && this._limiterConfig.enabled);
    if (this._limiterNode) {
      const thresh = Math.max(-24, Math.min(-0.5, this.truePeakDb));
      if (this._limiterNode.threshold) this._limiterNode.threshold.value = active ? thresh : 0;
      if (this._limiterNode.knee) this._limiterNode.knee.value = active ? this._limiterConfig.knee : 0;
      if (this._limiterNode.ratio) this._limiterNode.ratio.value = active ? this._limiterConfig.ratio : 1;
      if (this._limiterNode.attack) this._limiterNode.attack.value = this._limiterConfig.attack;
      if (this._limiterNode.release) this._limiterNode.release.value = this._limiterConfig.release;
    }
    if (this._ceilingGain && this._ceilingGain.gain) {
      const ceil = active ? Math.pow(10, this.truePeakDb / 20) : 1.0;
      this._ceilingGain.gain.value = clamp(ceil, 0.05, 1.0);
    }
  }

  _recomputeMasteringGain() {
    if (!Number.isFinite(this._measuredLufs) || this._measuredLufs <= -70) {
      this._makeupLinearGain = 1.0;
      this._makeupGainDb = 0;
    } else {
      const diffDb = this.targetLufs - this._measuredLufs;
      const rawLinear = Math.pow(10, diffDb / 20);
      this._makeupLinearGain = clamp(rawLinear, 0.1, 4.0);
      this._makeupGainDb = 20 * Math.log10(this._makeupLinearGain);
    }
    this._applyMasteringNodes();
  }

  _estimateGraphLoudness() {
    const hasTracks =
      this._sfxSchedule.length > 0
      || this._voiceSchedule.length > 0
      || this._bgmSchedule.length > 0;
    if (!hasTracks || !this.ctx) {
      this._measuredLufs = -Infinity;
      this._recomputeMasteringGain();
      return;
    }

    const baseSr = this.ctx.sampleRate || 48000;
    const durSec = Math.max(0.05, this.durationSec);
    // Use full sample rate up to 30s; cap sample count deterministically for very long scenes
    const estSr = durSec <= 30 ? baseSr : Math.max(12000, Math.min(baseSr, Math.floor((30 * baseSr) / durSec)));
    const totalSamples = Math.max(1, Math.round(durSec * estSr));
    const left = new Float32Array(totalSamples);
    const right = new Float32Array(totalSamples);

    const mixBufferAt = (buf, startSec, scale = 1.0) => {
      if (!buf || typeof buf.getChannelData !== 'function') return;
      const bufSr = buf.sampleRate || baseSr;
      const chL = buf.getChannelData(0);
      const chR = buf.numberOfChannels > 1 ? buf.getChannelData(1) : chL;
      const startIdx = Math.max(0, Math.round(startSec * estSr));
      if (startIdx >= totalSamples || chL.length === 0) return;

      if (bufSr === estSr) {
        const copyLen = Math.min(chL.length, totalSamples - startIdx);
        for (let i = 0; i < copyLen; i++) {
          const l = chL[i];
          const r = chR[i];
          left[startIdx + i] += Number.isFinite(l) ? l * scale : 0;
          right[startIdx + i] += Number.isFinite(r) ? r * scale : 0;
        }
      } else {
        const ratio = bufSr / estSr;
        const estLen = Math.min(Math.floor(chL.length / ratio), totalSamples - startIdx);
        for (let i = 0; i < estLen; i++) {
          const srcIdx = Math.min(chL.length - 1, Math.floor(i * ratio));
          const l = chL[srcIdx];
          const r = chR[srcIdx];
          left[startIdx + i] += Number.isFinite(l) ? l * scale : 0;
          right[startIdx + i] += Number.isFinite(r) ? r * scale : 0;
        }
      }
    };

    const dryGain = (this._reverbConfig && !this._usedFallbackReverb) ? this._reverbDryGain : 1.0;
    for (const sfx of this._sfxSchedule) {
      mixBufferAt(sfx.buffer, sfx.time, dryGain);
    }
    for (const voice of this._voiceSchedule) {
      mixBufferAt(voice.buffer, voice.time, dryGain);
    }
    for (const bgm of this._bgmSchedule) {
      const chL = bgm.buffer?.getChannelData?.(0);
      if (!chL || chL.length === 0) continue;
      const chR = bgm.buffer.numberOfChannels > 1 ? bgm.buffer.getChannelData(1) : chL;
      const bufSr = bgm.buffer.sampleRate || baseSr;
      const startIdx = Math.max(0, Math.round(bgm.start * estSr));
      const endIdx = Math.min(totalSamples, Math.round(bgm.end * estSr));
      if (endIdx <= startIdx) continue;
      const spanSec = Math.max(0.001, bgm.end - bgm.start);
      let fadeIn = normalizeFadeSec(bgm.fadeIn, 1.5, spanSec);
      let fadeOut = normalizeFadeSec(bgm.fadeOut, 2.0, spanSec);
      if (fadeIn + fadeOut > spanSec && fadeIn + fadeOut > 0) {
        const s = spanSec / (fadeIn + fadeOut);
        fadeIn *= s;
        fadeOut *= s;
      }
      const vol = clamp(finiteOr(bgm.volume, 0.14), 0, 2.0);
      const duckTo = clamp(finiteOr(bgm.duckTo, 0.28), 0, 1.0);

      for (let i = startIdx; i < endIdx; i++) {
        const tSec = i / estSr;
        const relSec = tSec - bgm.start;
        const srcSample = Math.floor(relSec * bufSr);
        const srcIdx = bgm.loop ? (srcSample % chL.length) : srcSample;
        if (srcIdx < 0 || srcIdx >= chL.length) continue;

        let g = vol * dryGain;
        if (fadeIn > 0 && tSec < bgm.start + fadeIn) {
          g *= clamp((tSec - bgm.start) / fadeIn, 0, 1);
        }
        if (fadeOut > 0 && tSec > bgm.end - fadeOut) {
          g *= clamp((bgm.end - tSec) / fadeOut, 0, 1);
        }
        let duck = 1.0;
        for (const span of this._duckSpans) {
          if (tSec <= span.start - 0.12 || tSec >= span.end + 0.25) continue;
          if (tSec < span.start) {
            duck = Math.min(duck, 1 - (1 - duckTo) * clamp((tSec - (span.start - 0.12)) / 0.12, 0, 1));
          } else if (tSec <= span.end) {
            duck = Math.min(duck, duckTo);
          } else {
            duck = Math.min(duck, duckTo + (1 - duckTo) * clamp((tSec - span.end) / 0.25, 0, 1));
          }
        }
        g *= duck;
        if (g <= 0) continue;
        const l = chL[srcIdx];
        const r = chR[srcIdx];
        left[i] += Number.isFinite(l) ? l * g : 0;
        right[i] += Number.isFinite(r) ? r * g : 0;
      }
    }

    const report = measureLoudnessLufs({ left, right, sampleRate: estSr });
    this._measuredLufs = report.integratedLufs;
    this._recomputeMasteringGain();
  }

  getMasteringState() {
    return {
      enabled: Boolean(this.masteringPreview),
      targetLufs: this.targetLufs,
      truePeakDb: this.truePeakDb,
      measuredLufs: this._measuredLufs,
      makeupGainDb: this.masteringPreview ? this._makeupGainDb : 0,
      makeupGain: this.masteringPreview ? this._makeupLinearGain : 1.0,
      limiterActive: Boolean(this.masteringPreview && this._limiterNode && this._limiterConfig.enabled),
    };
  }

  setMasteringPreview(opts = {}) {
    if (typeof opts === 'boolean') {
      this.masteringPreview = opts;
      this._applyMasteringNodes();
      return this;
    }
    if (!opts || typeof opts !== 'object' || Array.isArray(opts)) {
      throw new TypeError('setMasteringPreview requires a boolean or options object');
    }
    if (opts.enabled !== undefined || opts.masteringPreview !== undefined) {
      this.masteringPreview = Boolean(opts.enabled ?? opts.masteringPreview);
    }
    if (opts.targetLufs !== undefined) {
      if (typeof opts.targetLufs !== 'number' || !Number.isFinite(opts.targetLufs) || opts.targetLufs < -60 || opts.targetLufs > 0) {
        throw new RangeError(`WebAudioPlayer targetLufs must be a finite number in [-60, 0], got ${opts.targetLufs}`);
      }
      this.targetLufs = opts.targetLufs;
    }
    if (opts.truePeakDb !== undefined) {
      if (typeof opts.truePeakDb !== 'number' || !Number.isFinite(opts.truePeakDb) || opts.truePeakDb < -20 || opts.truePeakDb > 0) {
        throw new RangeError(`WebAudioPlayer truePeakDb must be a finite number in [-20, 0], got ${opts.truePeakDb}`);
      }
      this.truePeakDb = opts.truePeakDb;
    }
    if (opts.limiter !== undefined) {
      this._limiterConfig = normalizeLimiterOption(opts.limiter);
    }
    this._recomputeMasteringGain();
    return this;
  }

  init() {
    if (!this.ctx) {
      const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (typeof AudioCtx !== 'function') {
        throw new Error('WebAudioPlayer requires an AudioContext in non-browser environments');
      }
      this.ctx = new AudioCtx({ sampleRate: 48000 });
      this._ownsContext = true;
      if (!this.sampleBank.audioContext) {
        this.sampleBank.audioContext = this.ctx;
      }
    }
    if (!this.masterGain) {
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : this.masterVolume;
      this.masterGain.connect(this.ctx.destination);

      if (typeof this.ctx.createDynamicsCompressor === 'function') {
        this._preMasterGain = this.ctx.createGain();
        this._ceilingGain = this.ctx.createGain();
        this._limiterNode = this.ctx.createDynamicsCompressor();

        this._preMasterGain.connect(this._limiterNode);
        this._limiterNode.connect(this._ceilingGain);
        this._ceilingGain.connect(this.masterGain);
        this._applyMasteringNodes();
      }
    }
    return this.ctx;
  }

  _getOrCreateFoleyBuffer(ev, resolvedPan = undefined) {
    const sr = this.ctx.sampleRate || 48000;
    const pan = resolvedPan !== undefined ? resolvedPan : finiteOr(ev.pan, 0);
    const key = foleyCacheKey(ev, sr, pan);
    if (this._foleyBuffers.has(key)) {
      return this._foleyBuffers.get(key);
    }
    const pcm = generateFoleySamples({
      preset: ev.preset,
      sampleRate: sr,
      pitch: finiteOr(ev.pitch, 1.0),
      volume: finitePairOr(ev.volume, ev.gain, 0.75),
      pan,
      seed: finiteOr(ev.seed, 1),
      duration: ev.duration,
    });
    const audioBuffer = populateAudioBuffer(this.ctx, pcm);
    this._foleyBuffers.set(key, audioBuffer);
    return audioBuffer;
  }

  _teardownReverbBus() {
    for (const node of [this._dryBus, this._sendBus, this._reverbConvolver, this._wetBus]) {
      if (node && typeof node.disconnect === 'function') {
        try {
          node.disconnect();
        } catch {
          // ignore
        }
      }
    }
    this._dryBus = null;
    this._sendBus = null;
    this._reverbConvolver = null;
    this._wetBus = null;
    this._reverbConfig = null;
    this._reverbIr = null;
    this._reverbDryGain = 1.0;
    this._reverbWetGain = 0;
    this._hasGraphReverb = false;
    this._usedFallbackReverb = false;
  }

  _convolveFallbackBuffer(buffer, cueTime, reverbSend, preserveTail = true) {
    const sr = buffer.sampleRate ?? this.ctx.sampleRate ?? 48000;
    const dryL = buffer.getChannelData(0);
    const dryR = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : dryL;
    const dryLen = dryL.length;
    const dryGain = this._reverbDryGain;
    const wetGain = this._reverbWetGain;
    const send = clamp(reverbSend, 0, 1);

    if (send <= 0 || !this._reverbIr || wetGain <= 0) {
      if (dryGain === 1.0) return buffer;
      const scaledL = new Float32Array(dryLen);
      const scaledR = new Float32Array(dryLen);
      for (let i = 0; i < dryLen; i++) {
        scaledL[i] = dryL[i] * dryGain;
        scaledR[i] = dryR[i] * dryGain;
      }
      return populateAudioBuffer(this.ctx, { left: scaledL, right: scaledR, sampleRate: sr });
    }

    const wetBuf = convolveStereo({ left: dryL, right: dryR, sampleRate: sr }, this._reverbIr, {
      preserveTail,
    });
    const remainingSamples = Math.round((this.durationSec - cueTime) * sr);
    const outLen =
      preserveTail && remainingSamples > 0
        ? Math.min(wetBuf.left.length, remainingSamples)
        : Math.min(wetBuf.left.length, dryLen);
    const finalLen = Math.max(1, outLen);
    const outL = new Float32Array(finalLen);
    const outR = new Float32Array(finalLen);

    for (let i = 0; i < finalLen; i++) {
      const dl = i < dryLen ? dryL[i] : 0;
      const dr = i < dryLen ? dryR[i] : 0;
      outL[i] = dl * dryGain + wetBuf.left[i] * wetGain * send;
      outR[i] = dr * dryGain + wetBuf.right[i] * wetGain * send;
    }
    return populateAudioBuffer(this.ctx, { left: outL, right: outR, sampleRate: sr });
  }

  async _getOrLoadSampleBuffer(pathOrId, transformOpts = null, inlinePcm = null) {
    const sr = this.ctx.sampleRate || 48000;
    const tKey = transformOpts
      ? `tx:${pathOrId}:${sr}:${transformOpts.pitch ?? 1}:${transformOpts.volume ?? 1}:${transformOpts.pan ?? 0}`
      : `raw:${pathOrId}:${sr}`;

    if (!inlinePcm && this._sampleBuffers.has(tKey)) {
      return this._sampleBuffers.get(tKey);
    }

    let raw = inlinePcm;
    if (!raw) {
      raw = await this.sampleBank.loadSample(pathOrId, { audioContext: this.ctx });
    }
    const processed = transformOpts
      ? transformStereoBuffer(raw, { ...transformOpts, targetSampleRate: sr })
      : raw.sampleRate !== sr
        ? transformStereoBuffer(raw, { targetSampleRate: sr })
        : raw;

    const audioBuffer = populateAudioBuffer(this.ctx, processed);
    if (!inlinePcm) {
      this._sampleBuffers.set(tKey, audioBuffer);
    }
    return audioBuffer;
  }

  async prepareGraph(graphOrTimeline) {
    this.init();
    const graph =
      typeof graphOrTimeline?.toAudioEventGraph === 'function'
        ? graphOrTimeline.toAudioEventGraph()
        : graphOrTimeline;

    if (!graph || typeof graph !== 'object') {
      throw new TypeError('WebAudioPlayer.prepareGraph requires an AudioEventGraph or Timeline');
    }

    this.stop();
    this._teardownReverbBus();
    const rawDurationSec =
      Number.isFinite(graph.durationSec) && graph.durationSec > 0 ? graph.durationSec : 1;
    this.durationSec = Math.max(0.01, rawDurationSec);
    this._sfxSchedule = [];
    this._voiceSchedule = [];
    this._bgmSchedule = [];
    this._duckSpans = [];

    const sr = this.ctx.sampleRate || 48000;
    const rawSfx = Array.isArray(graph.sfxEvents) ? graph.sfxEvents : [];
    const voiceTracks = Array.isArray(graph.voiceTracks) ? graph.voiceTracks : [];
    const bgmTracks = Array.isArray(graph.bgmTracks) ? graph.bgmTracks : [];
    const ambientScores = Array.isArray(graph.ambientScores) ? graph.ambientScores : [];

    const hasEventSend =
      hasPositiveSend(rawSfx)
      || hasPositiveSend(voiceTracks)
      || hasPositiveSend(bgmTracks)
      || hasPositiveSend(ambientScores);
    const reverbConfig = normalizePlayerReverbConfig(graph.reverb, hasEventSend);
    let reverbActive = false;

    if (reverbConfig) {
      const cfg = REVERB_PRESET_CONFIGS[reverbConfig.preset];
      const dryGain = reverbConfig.dry !== undefined ? reverbConfig.dry : 1.0;
      const wetGain = reverbConfig.wet !== undefined ? reverbConfig.wet : cfg.defaultWet;
      if (!Number.isFinite(dryGain) || dryGain < 0) {
        throw new RangeError(`Invalid reverb dry gain: ${dryGain}`);
      }
      if (!Number.isFinite(wetGain) || wetGain < 0) {
        throw new RangeError(`Invalid reverb wet gain: ${wetGain}`);
      }
      this._reverbDryGain = dryGain;
      this._reverbWetGain = wetGain;
      this._reverbConfig = reverbConfig;
      if (reverbConfig.preset !== 'none') {
        this._hasGraphReverb = true;
        this._reverbIr = generateImpulseResponse({ ...reverbConfig, sampleRate: sr });
        reverbActive = this._reverbIr.durationSec > 0 && wetGain > 0;
      }
    }

    if (reverbActive && typeof this.ctx.createConvolver === 'function') {
      const convolver = this.ctx.createConvolver();
      convolver.normalize = false;
      convolver.buffer = populateAudioBuffer(this.ctx, this._reverbIr);

      const dryBus = this.ctx.createGain();
      dryBus.gain.value = this._reverbDryGain;
      dryBus.connect(this._getOutputInputNode());

      const sendBus = this.ctx.createGain();
      sendBus.gain.value = 1.0;

      const wetBus = this.ctx.createGain();
      wetBus.gain.value = this._reverbWetGain;

      sendBus.connect(convolver);
      convolver.connect(wetBus);
      wetBus.connect(this._getOutputInputNode());

      this._dryBus = dryBus;
      this._sendBus = sendBus;
      this._reverbConvolver = convolver;
      this._wetBus = wetBus;
    }

    const useFallbackReverb = reverbActive && !this._reverbConvolver;
    this._usedFallbackReverb = useFallbackReverb;

    // 1. Prepare SFX Events sorted deterministically by time
    const sortedSfx = rawSfx
      .map((ev, idx) => ({ ev, idx }))
      .filter(({ ev }) => ev && Number.isFinite(ev.time) && ev.time >= 0)
      .sort((a, b) => (a.ev.time - b.ev.time) || (a.idx - b.idx));

    const spatialOpts = {
      ...(graph.width !== undefined ? { width: graph.width } : {}),
      ...(graph.height !== undefined ? { height: graph.height } : {}),
    };

    for (const { ev } of sortedSfx) {
      const pitch = finiteOr(ev.pitch, 1.0);
      const volume = finitePairOr(ev.volume, ev.gain, 0.75);
      const pan = (ev._explicitPan === false && Number.isFinite(ev._resolvedPan))
        ? clamp(ev._resolvedPan, -1, 1)
        : resolveEventSpatialPan(ev, graph.camera ?? null, spatialOpts);
      const reverbSend = reverbActive
        ? clamp(finiteOr(ev.reverb, this._hasGraphReverb ? 1.0 : 0.0), 0, 1)
        : 0;

      let buffer;
      if (ev.sampleId !== undefined && ev.sampleId !== null && ev.sampleId !== '') {
        buffer = await this._getOrLoadSampleBuffer(ev.sampleId, {
          pitch,
          volume,
          pan,
        });
      } else if (isFoleyPreset(ev.preset)) {
        buffer = this._getOrCreateFoleyBuffer(ev, pan);
      } else if (ev.preset && this.sampleBank.has(ev.preset)) {
        buffer = await this._getOrLoadSampleBuffer(ev.preset, {
          pitch,
          volume,
          pan,
        });
      } else {
        throw new Error(`Unknown SFX preset or missing sampleId: ${String(ev.preset)}`);
      }

      if (useFallbackReverb) {
        buffer = this._convolveFallbackBuffer(buffer, ev.time, reverbSend, true);
      }

      this._sfxSchedule.push({
        time: ev.time,
        event: ev,
        buffer,
        reverbSend,
        scheduled: false,
      });
    }

    // 2. Prepare Voice Tracks & Duck Spans
    for (const track of voiceTracks) {
      if (!track || !Number.isFinite(track.time) || track.time < 0) continue;
      const srcPath = track.audioPath ?? track.adapterResult?.audioPath ?? track.src;
      const inlinePcm = track.pcm ?? track.adapterResult?.pcm;
      if (!srcPath && !inlinePcm) continue;

      let buffer = await this._getOrLoadSampleBuffer(
        srcPath || `inline-voice-${this._voiceSchedule.length}`,
        {
          pitch: finiteOr(track.pitch, 1.0),
          volume: finitePairOr(track.volume, track.gain, 1.0),
          pan: finiteOr(track.pan, 0),
        },
        inlinePcm
      );

      const reverbSend = reverbActive ? clamp(finiteOr(track.reverb, 0.0), 0, 1) : 0;
      const rawDur =
        Number.isFinite(track.durationSec) && track.durationSec > 0
          ? track.durationSec
          : Number.isFinite(track.adapterResult?.durationSec) && track.adapterResult.durationSec > 0
            ? track.adapterResult.durationSec
            : buffer.duration;
      const dur = Number.isFinite(rawDur) ? Math.max(0, rawDur) : 0;

      if (useFallbackReverb) {
        buffer = this._convolveFallbackBuffer(buffer, track.time, reverbSend, true);
      }

      const vStart = Math.max(0, track.time);
      const vEnd = vStart + dur;
      if (vEnd > vStart) {
        this._duckSpans.push({ start: vStart, end: vEnd });
      }

      this._voiceSchedule.push({
        time: vStart,
        durationSec: dur,
        buffer,
        reverbSend,
        scheduled: false,
      });
    }
    this._voiceSchedule.sort((a, b) => a.time - b.time);

    // 3. Prepare BGM Tracks
    for (const bgm of bgmTracks) {
      if (!bgm) continue;
      const srcPath = bgm.audioPath ?? bgm.src;
      const inlinePcm = bgm.pcm;
      if (!srcPath && !inlinePcm) continue;

      let buffer = await this._getOrLoadSampleBuffer(
        srcPath || `inline-bgm-${this._bgmSchedule.length}`,
        null,
        inlinePcm
      );
      const rawStart = finitePairOr(bgm.time, bgm.start, 0);
      const start = Math.max(0, rawStart);
      const loop = bgm.loop ?? true;
      const bufDur = Number.isFinite(buffer.duration) ? Math.max(0, buffer.duration) : 0;
      const maxEnd = loop
        ? this.durationSec
        : Math.min(this.durationSec, start + bufDur);
      const end =
        bgm.end !== undefined && bgm.end !== null && Number.isFinite(bgm.end)
          ? Math.min(maxEnd, bgm.end)
          : maxEnd;

      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
        continue;
      }

      const reverbSend = reverbActive ? clamp(finiteOr(bgm.reverb, 0.0), 0, 1) : 0;
      if (useFallbackReverb) {
        buffer = this._convolveFallbackBuffer(buffer, start, reverbSend, !loop);
      }

      const spanSec = end - start;
      this._bgmSchedule.push({
        start,
        end,
        loop,
        volume: clamp(finitePairOr(bgm.volume, bgm.gain, 0.14), 0, 2.0),
        duckTo: clamp(finiteOr(bgm.duckTo, 0.28), 0, 1.0),
        fadeIn: normalizeFadeSec(bgm.fadeIn, 1.5, spanSec),
        fadeOut: normalizeFadeSec(bgm.fadeOut, 2.0, spanSec),
        reverbSend,
        buffer,
      });
    }

    // 4. Prepare Procedural AmbientScore Tracks (identical generateAmbientScoreSamples PCM math)
    for (const score of ambientScores) {
      if (!score || typeof score !== 'object') continue;
      const rawStart = finitePairOr(score.time, score.start, 0);
      const start = Math.max(0, rawStart);
      const loop = Boolean(score.loop ?? false);

      let buffer;
      if (score.pcm && score.pcm.left) {
        buffer = await this._getOrLoadSampleBuffer(
          `inline-ambient-${this._bgmSchedule.length}`,
          null,
          {
            left: score.pcm.left,
            right: score.pcm.right ?? score.pcm.left,
            sampleRate: score.pcm.sampleRate ?? sr,
          }
        );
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
              : Math.max(0.1, (explicitEnd ?? this.durationSec) - start);
        const pcm = generateAmbientScoreSamples({
          ...recipeBase,
          durationSec: synthDuration,
          sampleRate: sr,
        });
        buffer = populateAudioBuffer(this.ctx, pcm);
      }

      const bufDur = Number.isFinite(buffer.duration) ? Math.max(0, buffer.duration) : 0;
      const maxEnd = loop
        ? this.durationSec
        : Math.min(this.durationSec, start + bufDur);
      const end =
        score.end !== undefined && score.end !== null && Number.isFinite(score.end)
          ? Math.min(maxEnd, score.end)
          : maxEnd;

      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
        continue;
      }

      const reverbSend = reverbActive ? clamp(finiteOr(score.reverb, 0.0), 0, 1) : 0;
      if (useFallbackReverb) {
        buffer = this._convolveFallbackBuffer(buffer, start, reverbSend, !loop);
      }

      const spanSec = end - start;
      this._bgmSchedule.push({
        start,
        end,
        loop,
        volume: clamp(finitePairOr(score.volume, score.gain, 0.16), 0, 2.0),
        duckTo: clamp(finiteOr(score.duckTo, 0.28), 0, 1.0),
        fadeIn: normalizeFadeSec(score.fadeIn, 1.5, spanSec),
        fadeOut: normalizeFadeSec(score.fadeOut, 2.0, spanSec),
        reverbSend,
        buffer,
      });
    }

    this._estimateGraphLoudness();
    return this;
  }

  _trackSource(source, gainNodes = null) {
    const extraNodes = Array.isArray(gainNodes)
      ? gainNodes.filter(Boolean)
      : gainNodes
        ? [gainNodes]
        : [];
    const entry = { source, extraNodes };
    this._activeSources.add(entry);
    source.onended = () => {
      this._activeSources.delete(entry);
      try {
        source.disconnect();
        for (const gn of extraNodes) gn.disconnect();
      } catch {
        // ignore already-disconnected nodes
      }
    };
    return entry;
  }

  _connectSourceToGraph(source, reverbSend = 0) {
    if (this._dryBus) {
      source.connect(this._dryBus);
      if (reverbSend > 0 && this._sendBus) {
        if (reverbSend === 1.0) {
          source.connect(this._sendBus);
          return null;
        }
        const sendGain = this.ctx.createGain();
        sendGain.gain.value = reverbSend;
        source.connect(sendGain);
        sendGain.connect(this._sendBus);
        return sendGain;
      }
      return null;
    }
    source.connect(this._getOutputInputNode());
    return null;
  }

  _stopActiveSources() {
    if (this._timerId !== null) {
      clearInterval(this._timerId);
      this._timerId = null;
    }
    for (const entry of this._activeSources) {
      try {
        entry.source.onended = null;
        entry.source.stop();
      } catch {
        // ignore stop errors on unstarted/finished nodes
      }
      try {
        entry.source.disconnect();
        for (const gn of entry.extraNodes) gn.disconnect();
      } catch {
        // ignore disconnect errors
      }
    }
    this._activeSources.clear();
  }

  _scheduleBgmTrack(bgm, fromSec) {
    if (
      !bgm ||
      !Number.isFinite(fromSec) ||
      !Number.isFinite(bgm.start) ||
      !Number.isFinite(bgm.end) ||
      bgm.end <= bgm.start ||
      fromSec >= bgm.end
    ) {
      return;
    }
    const ctx = this.ctx;
    const source = ctx.createBufferSource();
    source.buffer = bgm.buffer;
    source.loop = Boolean(bgm.loop);

    const bgmGain = ctx.createGain();
    source.connect(bgmGain);
    const trackedNodes = [bgmGain];
    if (this._dryBus) {
      bgmGain.connect(this._dryBus);
      if (bgm.reverbSend > 0 && this._sendBus) {
        if (bgm.reverbSend === 1.0) {
          bgmGain.connect(this._sendBus);
        } else {
          const sendGain = ctx.createGain();
          sendGain.gain.value = bgm.reverbSend;
          bgmGain.connect(sendGain);
          sendGain.connect(this._sendBus);
          trackedNodes.push(sendGain);
        }
      }
    } else {
      bgmGain.connect(this._getOutputInputNode());
    }

    const spanSec = Math.max(0.001, bgm.end - bgm.start);
    let fadeIn = normalizeFadeSec(bgm.fadeIn, 1.5, spanSec);
    let fadeOut = normalizeFadeSec(bgm.fadeOut, 2.0, spanSec);
    if (fadeIn + fadeOut > spanSec && fadeIn + fadeOut > 0) {
      const s = spanSec / (fadeIn + fadeOut);
      fadeIn *= s;
      fadeOut *= s;
    }

    const bgmVolume = clamp(finiteOr(bgm.volume, 0.14), 0, 2.0);
    const bgmDuckTo = clamp(finiteOr(bgm.duckTo, 0.28), 0, 1.0);

    const baseCtxTime = this._playStartCtxTime;
    const toCtxTime = (timelineSec) => baseCtxTime + (timelineSec - this._playStartOffsetSec);

    const effectiveStartSec = Math.max(bgm.start, fromSec);
    const delaySec = Math.max(0, effectiveStartSec - fromSec);
    const ctxStart = baseCtxTime + delaySec;
    const ctxEnd = toCtxTime(bgm.end);
    if (!Number.isFinite(ctxStart) || !Number.isFinite(ctxEnd) || ctxEnd <= ctxStart) {
      return;
    }

    const gainAtTime = (tSec) => {
      let g = bgmVolume;
      if (fadeIn > 0 && tSec < bgm.start + fadeIn) {
        g *= clamp((tSec - bgm.start) / fadeIn, 0, 1);
      }
      if (fadeOut > 0 && tSec > bgm.end - fadeOut) {
        g *= clamp((bgm.end - tSec) / fadeOut, 0, 1);
      }
      let duck = 1.0;
      for (const span of this._duckSpans) {
        if (tSec <= span.start - 0.12 || tSec >= span.end + 0.25) continue;
        if (tSec < span.start) {
          const u = clamp((tSec - (span.start - 0.12)) / 0.12, 0, 1);
          duck = Math.min(duck, 1 - (1 - bgmDuckTo) * u);
        } else if (tSec <= span.end) {
          duck = Math.min(duck, bgmDuckTo);
        } else {
          const u = clamp((tSec - span.end) / 0.25, 0, 1);
          duck = Math.min(duck, bgmDuckTo + (1 - bgmDuckTo) * u);
        }
      }
      const out = g * duck;
      return Number.isFinite(out) ? out : 0;
    };

    const gParam = bgmGain.gain;
    if (typeof gParam.cancelScheduledValues === 'function') {
      gParam.cancelScheduledValues(ctxStart);
    }

    // Build deterministic breakpoint times for fades and voiceover ducking ramps
    const breakpoints = new Set([effectiveStartSec, bgm.end]);
    if (fadeIn > 0 && bgm.start + fadeIn > effectiveStartSec && bgm.start + fadeIn < bgm.end) {
      breakpoints.add(bgm.start + fadeIn);
    }
    if (fadeOut > 0 && bgm.end - fadeOut > effectiveStartSec && bgm.end - fadeOut < bgm.end) {
      breakpoints.add(bgm.end - fadeOut);
    }
    for (const span of this._duckSpans) {
      const pts = [span.start - 0.12, span.start, span.end, span.end + 0.25];
      for (const p of pts) {
        if (p > effectiveStartSec && p < bgm.end) {
          breakpoints.add(p);
        }
      }
    }

    const sortedPts = Array.from(breakpoints).sort((a, b) => a - b);
    gParam.setValueAtTime(gainAtTime(sortedPts[0]), ctxStart);
    for (let i = 1; i < sortedPts.length; i++) {
      const t = sortedPts[i];
      gParam.linearRampToValueAtTime(gainAtTime(t), toCtxTime(t));
    }

    const offsetIntoClip =
      bgm.buffer.duration > 0
        ? bgm.loop
          ? (effectiveStartSec - bgm.start) % bgm.buffer.duration
          : effectiveStartSec - bgm.start
        : 0;

    this._trackSource(source, trackedNodes);
    source.start(ctxStart, Math.max(0, offsetIntoClip));
    if (typeof source.stop === 'function') {
      source.stop(ctxEnd);
    }
  }

  _schedulerTick() {
    if (!this._isPlaying || !this.ctx) return;
    const nowOffset = this.getCurrentTime();
    const horizon = Math.min(this.durationSec, nowOffset + this.lookaheadSec);
    const windowStart = this._scheduleCursorSec;

    const scheduleItem = (item) => {
      if (item.scheduled) return;
      const itemEnd = item.time + item.buffer.duration;
      if (itemEnd <= this._playStartOffsetSec) {
        item.scheduled = true;
        return;
      }
      if (item.time >= horizon) return;
      if (item.time < windowStart - 1e-9 && item.time < this._playStartOffsetSec) {
        // Mid-clip start on seek/play
        const clipOffset = this._playStartOffsetSec - item.time;
        if (clipOffset < item.buffer.duration) {
          const source = this.ctx.createBufferSource();
          source.buffer = item.buffer;
          const sendGain = this._connectSourceToGraph(source, item.reverbSend ?? 0);
          this._trackSource(source, sendGain);
          source.start(this._playStartCtxTime, clipOffset);
        }
        item.scheduled = true;
        return;
      }

      if (item.time >= windowStart - 1e-9 && item.time < horizon) {
        const whenCtx = this._playStartCtxTime + (item.time - this._playStartOffsetSec);
        const source = this.ctx.createBufferSource();
        source.buffer = item.buffer;
        const sendGain = this._connectSourceToGraph(source, item.reverbSend ?? 0);
        this._trackSource(source, sendGain);
        source.start(Math.max(this.ctx.currentTime, whenCtx));
        item.scheduled = true;
      }
    };

    for (const sfx of this._sfxSchedule) scheduleItem(sfx);
    for (const voice of this._voiceSchedule) scheduleItem(voice);

    this._scheduleCursorSec = Math.max(this._scheduleCursorSec, horizon);

    if (nowOffset >= this.durationSec) {
      this._isPlaying = false;
      this._pausedAtSec = this.durationSec;
      if (this._timerId !== null) {
        clearInterval(this._timerId);
        this._timerId = null;
      }
    }
  }

  play(fromFrameOrSec = this._pausedAtSec, opts = {}) {
    this.init();
    if (this.ctx.state === 'suspended' && typeof this.ctx.resume === 'function') {
      this.ctx.resume();
    }
    this._stopActiveSources();

    const unit = opts.unit ?? 'seconds';
    const fps = opts.fps ?? this.fps;
    const rawSec = unit === 'frame' ? fromFrameOrSec / fps : fromFrameOrSec;
    const startOffset = clamp(Number.isFinite(rawSec) ? rawSec : 0, 0, this.durationSec);

    this._playStartCtxTime = this.ctx.currentTime;
    this._playStartOffsetSec = startOffset;
    this._scheduleCursorSec = startOffset;
    this._pausedAtSec = startOffset;
    this._isPlaying = true;

    for (const sfx of this._sfxSchedule) {
      sfx.scheduled = sfx.time + sfx.buffer.duration <= startOffset;
    }
    for (const voice of this._voiceSchedule) {
      voice.scheduled = voice.time + voice.buffer.duration <= startOffset;
    }
    for (const bgm of this._bgmSchedule) {
      this._scheduleBgmTrack(bgm, startOffset);
    }

    this._schedulerTick();
    if (this._isPlaying) {
      this._timerId = setInterval(() => this._schedulerTick(), this.scheduleIntervalMs);
      if (typeof this._timerId?.unref === 'function') {
        this._timerId.unref();
      }
    }
    return this;
  }

  pause() {
    if (this._isPlaying) {
      this._pausedAtSec = this.getCurrentTime();
    }
    this._isPlaying = false;
    this._stopActiveSources();
    return this;
  }

  stop() {
    this._isPlaying = false;
    this._pausedAtSec = 0;
    this._scheduleCursorSec = 0;
    this._stopActiveSources();
    return this;
  }

  async seek(frameOrSec, opts = {}) {
    const unit = opts.unit ?? 'frame';
    const fps = opts.fps ?? this.fps;
    const audition = opts.audition ?? true;
    const rawSec = unit === 'frame' ? frameOrSec / fps : frameOrSec;
    const t = clamp(Number.isFinite(rawSec) ? rawSec : 0, 0, this.durationSec);

    if (this._isPlaying) {
      this.play(t, { unit: 'seconds', fps });
      return this;
    }

    this._pausedAtSec = t;
    if (audition) {
      const halfFrame = 0.5 / Math.max(1, fps);
      for (const sfx of this._sfxSchedule) {
        if (Math.abs(sfx.time - t) <= halfFrame) {
          this._playPreparedBuffer(sfx.buffer, sfx.reverbSend ?? 0);
        }
      }
    }
    return this;
  }

  _playPreparedBuffer(buffer, reverbSend = 0) {
    this.init();
    if (this.ctx.state === 'suspended' && typeof this.ctx.resume === 'function') {
      this.ctx.resume();
    }
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    const sendGain = this._connectSourceToGraph(source, reverbSend);
    this._trackSource(source, sendGain);
    source.start(this.ctx.currentTime);
    return source;
  }

  async auditionSfx(cue) {
    this.init();
    const ev = typeof cue === 'string' ? { preset: cue } : (cue ?? {});
    const pitch = finiteOr(ev.pitch, 1.0);
    const volume = finitePairOr(ev.volume, ev.gain, 0.75);
    const pan = finiteOr(ev.pan, 0);
    const reverbSend = this._reverbIr
      ? clamp(finiteOr(ev.reverb, this._hasGraphReverb ? 1.0 : 0.0), 0, 1)
      : 0;
    let buffer;
    if (ev.sampleId !== undefined && ev.sampleId !== null && ev.sampleId !== '') {
      buffer = await this._getOrLoadSampleBuffer(ev.sampleId, {
        pitch,
        volume,
        pan,
      });
    } else if (isFoleyPreset(ev.preset)) {
      buffer = this._getOrCreateFoleyBuffer(ev, pan);
    } else if (ev.preset && this.sampleBank.has(ev.preset)) {
      buffer = await this._getOrLoadSampleBuffer(ev.preset, {
        pitch,
        volume,
        pan,
      });
    } else {
      throw new Error(`Cannot audition unknown SFX cue: ${String(ev.preset ?? cue)}`);
    }
    if (this._reverbIr && !this._reverbConvolver && this._reverbWetGain > 0) {
      buffer = this._convolveFallbackBuffer(buffer, 0, reverbSend, false);
    }
    return this._playPreparedBuffer(buffer, reverbSend);
  }

  setMasterVolume(volume) {
    this.masterVolume = clamp(Number.isFinite(volume) ? volume : 1.0, 0, 2.0);
    if (this.masterGain) {
      this.masterGain.gain.value = this.muted ? 0 : this.masterVolume;
    }
    return this;
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    if (this.masterGain) {
      this.masterGain.gain.value = this.muted ? 0 : this.masterVolume;
    }
    return this;
  }

  getCurrentTime() {
    if (!this._isPlaying || !this.ctx) {
      return this._pausedAtSec;
    }
    const elapsed = Math.max(0, this.ctx.currentTime - this._playStartCtxTime);
    return Math.min(this.durationSec, this._playStartOffsetSec + elapsed);
  }

  dispose() {
    this.stop();
    this._teardownReverbBus();
    this._foleyBuffers.clear();
    this._sampleBuffers.clear();
    this._sfxSchedule = [];
    this._voiceSchedule = [];
    this._bgmSchedule = [];
    this._duckSpans = [];
    for (const node of [this._preMasterGain, this._limiterNode, this._ceilingGain, this.masterGain]) {
      if (node && typeof node.disconnect === 'function') {
        try {
          node.disconnect();
        } catch {
          // ignore
        }
      }
    }
    this._preMasterGain = null;
    this._limiterNode = null;
    this._ceilingGain = null;
    this.masterGain = null;
    if (this._ownsContext && this.ctx && typeof this.ctx.close === 'function') {
      this.ctx.close();
      this.ctx = null;
      this._ownsContext = false;
    }
  }
}

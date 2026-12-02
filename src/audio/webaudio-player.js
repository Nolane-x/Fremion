/**
 * Browser Studio Live WebAudio Scheduler & Scrub Auditioner
 * Pure ESM, ZERO node:* imports, safe to import in Node without window/AudioContext globals.
 * Consumes the exact same AudioEventGraph and generateFoleySamples() PCM math as OfflineMixer.
 */

import { clamp } from '../core/easing.js';
import { generateFoleySamples, isFoleyPreset, resolveFoleyPreset } from './foley.js';
import { SampleBank, transformStereoBuffer } from './sample-bank.js';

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

function foleyCacheKey(ev, sampleRate) {
  const preset = resolveFoleyPreset(ev.preset) ?? ev.preset;
  const pitch = finiteOr(ev.pitch, 1.0);
  const volume = finitePairOr(ev.volume, ev.gain, 0.75);
  const pan = finiteOr(ev.pan, 0);
  const seed = finiteOr(ev.seed, 1);
  const dur = ev.duration ?? 'default';
  return `foley:${preset}:${sampleRate}:${pitch}:${volume}:${pan}:${seed}:${dur}`;
}

export class WebAudioPlayer {
  constructor(opts = {}) {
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
    }
    return this.ctx;
  }

  _getOrCreateFoleyBuffer(ev) {
    const sr = this.ctx.sampleRate || 48000;
    const key = foleyCacheKey(ev, sr);
    if (this._foleyBuffers.has(key)) {
      return this._foleyBuffers.get(key);
    }
    const pcm = generateFoleySamples({
      preset: ev.preset,
      sampleRate: sr,
      pitch: finiteOr(ev.pitch, 1.0),
      volume: finitePairOr(ev.volume, ev.gain, 0.75),
      pan: finiteOr(ev.pan, 0),
      seed: finiteOr(ev.seed, 1),
      duration: ev.duration,
    });
    const audioBuffer = populateAudioBuffer(this.ctx, pcm);
    this._foleyBuffers.set(key, audioBuffer);
    return audioBuffer;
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
    const rawDurationSec =
      Number.isFinite(graph.durationSec) && graph.durationSec > 0 ? graph.durationSec : 1;
    this.durationSec = Math.max(0.01, rawDurationSec);
    this._sfxSchedule = [];
    this._voiceSchedule = [];
    this._bgmSchedule = [];
    this._duckSpans = [];

    // 1. Prepare SFX Events sorted deterministically by time
    const rawSfx = Array.isArray(graph.sfxEvents) ? graph.sfxEvents : [];
    const sortedSfx = rawSfx
      .map((ev, idx) => ({ ev, idx }))
      .filter(({ ev }) => ev && Number.isFinite(ev.time) && ev.time >= 0)
      .sort((a, b) => (a.ev.time - b.ev.time) || (a.idx - b.idx));

    for (const { ev } of sortedSfx) {
      const pitch = finiteOr(ev.pitch, 1.0);
      const volume = finitePairOr(ev.volume, ev.gain, 0.75);
      const pan = finiteOr(ev.pan, 0);

      let buffer;
      if (ev.sampleId !== undefined && ev.sampleId !== null && ev.sampleId !== '') {
        buffer = await this._getOrLoadSampleBuffer(ev.sampleId, {
          pitch,
          volume,
          pan,
        });
      } else if (isFoleyPreset(ev.preset)) {
        buffer = this._getOrCreateFoleyBuffer(ev);
      } else if (ev.preset && this.sampleBank.has(ev.preset)) {
        buffer = await this._getOrLoadSampleBuffer(ev.preset, {
          pitch,
          volume,
          pan,
        });
      } else {
        throw new Error(`Unknown SFX preset or missing sampleId: ${String(ev.preset)}`);
      }
      this._sfxSchedule.push({
        time: ev.time,
        event: ev,
        buffer,
        scheduled: false,
      });
    }

    // 2. Prepare Voice Tracks & Duck Spans
    const voiceTracks = Array.isArray(graph.voiceTracks) ? graph.voiceTracks : [];
    for (const track of voiceTracks) {
      if (!track || !Number.isFinite(track.time) || track.time < 0) continue;
      const srcPath = track.audioPath ?? track.adapterResult?.audioPath ?? track.src;
      const inlinePcm = track.pcm ?? track.adapterResult?.pcm;
      if (!srcPath && !inlinePcm) continue;

      const buffer = await this._getOrLoadSampleBuffer(
        srcPath || `inline-voice-${this._voiceSchedule.length}`,
        {
          pitch: finiteOr(track.pitch, 1.0),
          volume: finitePairOr(track.volume, track.gain, 1.0),
          pan: finiteOr(track.pan, 0),
        },
        inlinePcm
      );

      const rawDur = Number.isFinite(track.durationSec)
        ? track.durationSec
        : Number.isFinite(track.adapterResult?.durationSec)
          ? track.adapterResult.durationSec
          : buffer.duration;
      const dur = Number.isFinite(rawDur) ? Math.max(0, rawDur) : 0;

      const vStart = Math.max(0, track.time);
      const vEnd = vStart + dur;
      if (vEnd > vStart) {
        this._duckSpans.push({ start: vStart, end: vEnd });
      }

      this._voiceSchedule.push({
        time: vStart,
        durationSec: dur,
        buffer,
        scheduled: false,
      });
    }
    this._voiceSchedule.sort((a, b) => a.time - b.time);

    // 3. Prepare BGM Tracks
    const bgmTracks = Array.isArray(graph.bgmTracks) ? graph.bgmTracks : [];
    for (const bgm of bgmTracks) {
      if (!bgm) continue;
      const srcPath = bgm.audioPath ?? bgm.src;
      const inlinePcm = bgm.pcm;
      if (!srcPath && !inlinePcm) continue;

      const buffer = await this._getOrLoadSampleBuffer(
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

      const spanSec = end - start;
      this._bgmSchedule.push({
        start,
        end,
        loop,
        volume: clamp(finitePairOr(bgm.volume, bgm.gain, 0.14), 0, 2.0),
        duckTo: clamp(finiteOr(bgm.duckTo, 0.28), 0, 1.0),
        fadeIn: normalizeFadeSec(bgm.fadeIn, 1.5, spanSec),
        fadeOut: normalizeFadeSec(bgm.fadeOut, 2.0, spanSec),
        buffer,
      });
    }

    return this;
  }

  _trackSource(source, gainNode = null) {
    const entry = { source, gainNode };
    this._activeSources.add(entry);
    source.onended = () => {
      this._activeSources.delete(entry);
      try {
        source.disconnect();
        if (gainNode) gainNode.disconnect();
      } catch {
        // ignore already-disconnected nodes
      }
    };
    return entry;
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
        if (entry.gainNode) entry.gainNode.disconnect();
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
    bgmGain.connect(this.masterGain);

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

    this._trackSource(source, bgmGain);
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
          source.connect(this.masterGain);
          this._trackSource(source);
          source.start(this._playStartCtxTime, clipOffset);
        }
        item.scheduled = true;
        return;
      }

      if (item.time >= windowStart - 1e-9 && item.time < horizon) {
        const whenCtx = this._playStartCtxTime + (item.time - this._playStartOffsetSec);
        const source = this.ctx.createBufferSource();
        source.buffer = item.buffer;
        source.connect(this.masterGain);
        this._trackSource(source);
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
          this._playPreparedBuffer(sfx.buffer);
        }
      }
    }
    return this;
  }

  _playPreparedBuffer(buffer) {
    this.init();
    if (this.ctx.state === 'suspended' && typeof this.ctx.resume === 'function') {
      this.ctx.resume();
    }
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.masterGain);
    this._trackSource(source);
    source.start(this.ctx.currentTime);
    return source;
  }

  async auditionSfx(cue) {
    this.init();
    const ev = typeof cue === 'string' ? { preset: cue } : (cue ?? {});
    const pitch = finiteOr(ev.pitch, 1.0);
    const volume = finitePairOr(ev.volume, ev.gain, 0.75);
    const pan = finiteOr(ev.pan, 0);
    let buffer;
    if (ev.sampleId !== undefined && ev.sampleId !== null && ev.sampleId !== '') {
      buffer = await this._getOrLoadSampleBuffer(ev.sampleId, {
        pitch,
        volume,
        pan,
      });
    } else if (isFoleyPreset(ev.preset)) {
      buffer = this._getOrCreateFoleyBuffer(ev);
    } else if (ev.preset && this.sampleBank.has(ev.preset)) {
      buffer = await this._getOrLoadSampleBuffer(ev.preset, {
        pitch,
        volume,
        pan,
      });
    } else {
      throw new Error(`Cannot audition unknown SFX cue: ${String(ev.preset ?? cue)}`);
    }
    return this._playPreparedBuffer(buffer);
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
    this._foleyBuffers.clear();
    this._sampleBuffers.clear();
    this._sfxSchedule = [];
    this._voiceSchedule = [];
    this._bgmSchedule = [];
    this._duckSpans = [];
    if (this.masterGain) {
      try {
        this.masterGain.disconnect();
      } catch {
        // ignore
      }
      this.masterGain = null;
    }
    if (this._ownsContext && this.ctx && typeof this.ctx.close === 'function') {
      this.ctx.close();
      this.ctx = null;
      this._ownsContext = false;
    }
  }
}

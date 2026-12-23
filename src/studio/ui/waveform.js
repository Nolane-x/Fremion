/**
 * Fremion Browser Studio v2 — Pure-JS Audio Waveform Peak Extractor & Strip Controller
 *
 * Shared between Node (`/api/audio-peaks`) and Browser Studio (`#waveform-canvas` + `#waveform-marker-track`).
 * Zero Node dependencies, zero external URLs, zero legacy system serif fallbacks, zero Math.random/Date.now.
 */

const OBSIDIAN_MARKER_COLORS = new Set(['#EAB308', '#60A5FA', '#F87171', '#14B8A6', '#F5F5F7']);

function safeMarkerColor(raw) {
  if (typeof raw !== 'string') return '';
  const up = raw.trim().toUpperCase();
  return OBSIDIAN_MARKER_COLORS.has(up) ? up : '';
}

function nfc(val) {
  if (val === undefined || val === null) return '';
  return String(val).normalize('NFC');
}

function clamp(val, min, max) {
  return val < min ? min : val > max ? max : val;
}

function clampInt(val, min, max) {
  const n = Number(val);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function round4(v) {
  if (!Number.isFinite(v)) return 0;
  const r = Math.round(v * 10000) / 10000;
  return Object.is(r, -0) ? 0 : r;
}

/**
 * Downsample stereo/mono audio samples into `bucketCount` min/max/rms amplitude buckets.
 * Exact deterministic math shared between Node peak API and Browser Studio client.
 */
export function computeWaveformPeaks(stereoBuffer, bucketCount = 480) {
  if (!Number.isInteger(bucketCount) || bucketCount < 16 || bucketCount > 4096) {
    throw new RangeError(`computeWaveformPeaks bucketCount must be an integer in [16, 4096], got ${bucketCount}`);
  }
  if (!stereoBuffer || typeof stereoBuffer !== 'object') {
    throw new TypeError('computeWaveformPeaks requires a stereo buffer { left, right } or Float32Array');
  }

  const isTypedMono = ArrayBuffer.isView(stereoBuffer);
  const left = isTypedMono ? stereoBuffer : stereoBuffer.left;
  const right = isTypedMono ? stereoBuffer : (stereoBuffer.right ?? left);

  if (!left || typeof left.length !== 'number') {
    throw new TypeError('computeWaveformPeaks requires left channel sample array');
  }

  const sampleCount = Math.min(left.length, right?.length ?? left.length);
  const min = new Array(bucketCount).fill(0);
  const max = new Array(bucketCount).fill(0);
  const rms = new Array(bucketCount).fill(0);

  if (sampleCount > 0) {
    for (let b = 0; b < bucketCount; b++) {
      const i0 = Math.floor((b * sampleCount) / bucketCount);
      const i1 = Math.max(i0 + 1, Math.floor(((b + 1) * sampleCount) / bucketCount));
      const end = Math.min(sampleCount, i1);
      if (i0 >= sampleCount) {
        min[b] = 0;
        max[b] = 0;
        rms[b] = 0;
        continue;
      }

      let bMin = Infinity;
      let bMax = -Infinity;
      let sumSq = 0;
      let count = 0;

      for (let i = i0; i < end; i++) {
        const l = Number.isFinite(left[i]) ? left[i] : 0;
        const r = Number.isFinite(right[i]) ? right[i] : 0;
        const s = 0.5 * (l + r);
        if (s < bMin) bMin = s;
        if (s > bMax) bMax = s;
        sumSq += s * s;
        count += 1;
      }

      if (count > 0) {
        min[b] = round4(bMin);
        max[b] = round4(bMax);
        rms[b] = round4(Math.sqrt(sumSq / count));
      }
    }
  }

  const sampleRate = Number.isFinite(stereoBuffer.sampleRate) && stereoBuffer.sampleRate > 0
    ? stereoBuffer.sampleRate
    : 48000;
  const durationSec = Number.isFinite(stereoBuffer.durationSec) && stereoBuffer.durationSec > 0
    ? stereoBuffer.durationSec
    : (sampleCount > 0 ? sampleCount / sampleRate : 0);

  return {
    buckets: bucketCount,
    sampleRate,
    durationSec,
    min,
    max,
    rms,
  };
}

export class WaveformStripController {
  constructor(opts = {}) {
    if (!opts.canvas || !opts.markerTrack) {
      throw new TypeError('WaveformStripController requires canvas and markerTrack elements');
    }
    this.canvas = opts.canvas;
    this.ctx = this.canvas.getContext('2d');
    this.markerTrack = opts.markerTrack;

    this.getDurationSec = opts.getDurationSec ?? (() => 1);
    this.getFps = opts.getFps ?? (() => 60);
    this.getCurrentFrame = opts.getCurrentFrame ?? (() => 0);
    this.getDurationInFrames = opts.getDurationInFrames ?? (() => 1);
    this.getRippleMode = opts.getRippleMode ?? (() => false);

    this.onSeek = opts.onSeek ?? (() => {});
    this.onMarkerStart = opts.onMarkerStart ?? (() => {});
    this.onMarkerDrag = opts.onMarkerDrag ?? (() => {});
    this.onMarkerCommit = opts.onMarkerCommit ?? (() => {});
    this.onMarkersRendered = typeof opts.onMarkersRendered === 'function' ? opts.onMarkersRendered : null;

    this.peaks = null;
    this.markers = [];
    this.beats = [];
    this.chapters = [];

    this._cssWidth = 600;
    this._cssHeight = 44;
    this._scrubbing = false;
    this._markerDrag = null;
    this._ro = null;

    this._bindEvents();
    this.resize();
  }

  _bindEvents() {
    if (typeof ResizeObserver === 'function' && this.canvas.parentElement) {
      this._ro = new ResizeObserver(() => this.resize());
      this._ro.observe(this.canvas.parentElement);
    }

    const scrubAtClientX = (clientX) => {
      const rect = this.canvas.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;
      const u = clamp((clientX - rect.left) / rect.width, 0, 1);
      const maxFrame = Math.max(0, (this.getDurationInFrames() || 1) - 1);
      const targetFrame = clampInt(Math.round(u * maxFrame), 0, maxFrame);
      this.onSeek(targetFrame);
    };

    this._onCanvasPointerDown = (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      this._scrubbing = true;
      try {
        this.canvas.setPointerCapture?.(e.pointerId);
      } catch {
        // synthetic PointerEvent fallback
      }
      scrubAtClientX(e.clientX);
      window.addEventListener('pointermove', this._onCanvasPointerMove);
      window.addEventListener('pointerup', this._onCanvasPointerUp);
      window.addEventListener('pointercancel', this._onCanvasPointerUp);
    };

    this._onCanvasPointerMove = (e) => {
      if (!this._scrubbing) return;
      scrubAtClientX(e.clientX);
    };

    this._onCanvasPointerUp = (e) => {
      if (!this._scrubbing) return;
      this._scrubbing = false;
      try {
        this.canvas.releasePointerCapture?.(e.pointerId);
      } catch {
        // ignore
      }
      window.removeEventListener('pointermove', this._onCanvasPointerMove);
      window.removeEventListener('pointerup', this._onCanvasPointerUp);
      window.removeEventListener('pointercancel', this._onCanvasPointerUp);
    };

    this.canvas.addEventListener('pointerdown', this._onCanvasPointerDown);

    this._onWindowResize = () => this.resize();
    window.addEventListener('resize', this._onWindowResize);
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const cssW = Math.max(120, Math.floor(rect.width || this.canvas.clientWidth || 600));
    const cssH = Math.max(32, Math.floor(rect.height || this.canvas.clientHeight || 44));
    const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
    this._cssWidth = cssW;
    this._cssHeight = cssH;

    const targetW = Math.max(1, Math.round(cssW * dpr));
    const targetH = Math.max(1, Math.round(cssH * dpr));
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }
    this.draw();
    this._fitMarkerOverlaps();
  }

  setPeaks(peakData) {
    this.peaks = peakData && typeof peakData === 'object' ? peakData : null;
    this.draw();
  }

  setMarkers({ markers = [], beats = [], chapters = [] } = {}) {
    this.markers = Array.isArray(markers) ? markers : [];
    this.beats = Array.isArray(beats) ? beats : [];
    this.chapters = Array.isArray(chapters) ? chapters : [];
    this._renderMarkerTrack();
  }

  _renderMarkerTrack() {
    this.markerTrack.textContent = '';
    const dur = Math.max(1e-6, this.getDurationSec() || 1);
    const fps = Math.max(1, this.getFps() || 60);
    const maxFrame = Math.max(0, (this.getDurationInFrames() || 1) - 1);
    const frag = document.createDocumentFragment();

    // Render chapter & beat reference pins
    for (const ch of this.chapters) {
      const title = nfc(ch?.title ?? '');
      const time = Number.isFinite(ch?.time) ? ch.time : 0;
      if (!title) continue;
      const pct = clamp((time / dur) * 100, 0, 100);
      const pin = document.createElement('button');
      pin.type = 'button';
      pin.className = 'fm-wf-pin fm-wf-pin-chapter chapter-marker';
      pin.dataset.chapter = title;
      pin.dataset.markerStart = String(time);
      pin.dataset.markerEnd = String(time);
      pin.style.left = `${pct}%`;
      pin.title = `${title} (${time.toFixed(2)}s)`;
      pin.textContent = title;
      pin.addEventListener('click', () => {
        const f = clampInt(Math.round(time * fps), 0, maxFrame);
        this.onSeek(f);
      });
      frag.appendChild(pin);
    }

    for (const beat of this.beats) {
      const beatId = nfc(beat?.id ?? '');
      const start = Number.isFinite(beat?.start) ? beat.start : 0;
      const end = Number.isFinite(beat?.end) ? beat.end : start;
      if (!beatId) continue;
      const pct = clamp((start / dur) * 100, 0, 100);
      const pin = document.createElement('button');
      pin.type = 'button';
      pin.className = 'fm-wf-pin fm-wf-pin-beat beat-marker';
      pin.dataset.beatId = beatId;
      pin.dataset.markerStart = String(start);
      pin.dataset.markerEnd = String(end);
      pin.style.left = `${pct}%`;
      pin.title = `${beatId} (${start.toFixed(2)}s–${end.toFixed(2)}s)`;
      pin.textContent = beatId;
      pin.addEventListener('click', () => {
        const f = clampInt(Math.round(start * fps), 0, maxFrame);
        this.onSeek(f);
      });
      frag.appendChild(pin);
    }

    // Render draggable named timeline markers
    for (const m of this.markers) {
      const name = nfc(m?.name ?? '');
      const time = Number.isFinite(m?.time) ? m.time : 0;
      if (!name) continue;
      const locked = Boolean(m?.locked);
      const pct = clamp((time / dur) * 100, 0, 100);

      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = `fm-wf-marker${locked ? ' is-locked' : ''}`;
      pill.dataset.markerName = name;
      pill.dataset.markerTime = String(time);
      if (locked) pill.dataset.locked = 'true';
      const color = safeMarkerColor(m?.color);
      if (color) {
        pill.dataset.markerColor = color;
        pill.style.borderColor = color;
        pill.style.color = color;
        pill.style.backgroundColor = '#111116';
      }
      pill.style.left = `${pct}%`;
      pill.title = locked ? `${name} (${time.toFixed(2)}s, locked)` : `${name} (${time.toFixed(2)}s · drag, Shift=toggle ripple)`;
      pill.textContent = locked ? `${name} [L]` : name;

      this._bindMarkerDrag(pill, name, time, locked);
      frag.appendChild(pill);
    }

    this.markerTrack.appendChild(frag);
    this._fitMarkerOverlaps();
    this.onMarkersRendered?.();
  }

  _fitMarkerOverlaps() {
    const track = this.markerTrack;
    if (!track || typeof track.querySelectorAll !== 'function') return;
    const trackRect = track.getBoundingClientRect?.();
    if (!trackRect || !Number.isFinite(trackRect.left)) return;
    const trackW = trackRect.width || track.clientWidth || 0;
    if (trackW <= 0) return;

    const chips = Array.from(track.querySelectorAll('.fm-wf-pin, .fm-wf-marker'));
    if (chips.length === 0) return;

    // Reset layout overrides back to canonical unshifted anchor before measuring natural sizes
    for (const el of chips) {
      if (el.dataset) {
        if (!el.dataset.anchorPct) {
          const rawPct = Number.parseFloat(el.style?.left);
          el.dataset.anchorPct = String(Number.isFinite(rawPct) ? clamp(rawPct, 0, 100) : 0);
        } else {
          el.style.left = `${el.dataset.anchorPct}%`;
        }
      }
      el.style.maxWidth = '';
    }

    const items = chips.map((el) => {
      const anchorPct = el.dataset?.anchorPct !== undefined
        ? (Number.parseFloat(el.dataset.anchorPct) || 0)
        : (Number.parseFloat(el.style?.left) || 0);
      const clampedPct = clamp(anchorPct, 0, 100);
      const anchorX = (clampedPct / 100) * trackW;
      const r = el.getBoundingClientRect?.();
      const natW = r && Number.isFinite(r.width) && r.width > 0 ? r.width : 18;
      return {
        el,
        isMarker: el.classList.contains('fm-wf-marker'),
        anchorPct: clampedPct,
        anchorX,
        natW,
        w: natW,
        left: 0,
      };
    });
    items.sort((a, b) => (a.anchorX - b.anchorX) || (Number(b.isMarker) - Number(a.isMarker)));

    const gap = 2;
    const minW = 18;
    const n = items.length;
    const effGap = trackW >= n + Math.max(0, n - 1) * gap ? gap : 0;
    const totalMin = n * minW + Math.max(0, n - 1) * effGap;
    const effMinW = totalMin <= trackW
      ? minW
      : Math.max(1, Math.floor((trackW - Math.max(0, n - 1) * effGap) / n));

    // Stage A: Budget widths against adjacent anchors (preserving minW for neighboring pins/markers)
    for (let i = 0; i < n; i++) {
      const item = items[i];
      if (item.isMarker) {
        const leftBound = i === 0
          ? 0
          : (items[i - 1].anchorX + (items[i - 1].isMarker ? effMinW / 2 : effMinW) + effGap);
        const rightBound = i + 1 === n
          ? trackW
          : (items[i + 1].anchorX - (items[i + 1].isMarker ? effMinW / 2 : 2) - effGap);
        const leftAllow = item.anchorX - leftBound;
        const rightAllow = rightBound - item.anchorX;
        let cap;
        if (leftAllow <= 0 && rightAllow > 0) {
          cap = rightBound - Math.max(0, leftBound);
        } else if (rightAllow <= 0 && leftAllow > 0) {
          cap = Math.min(trackW, rightBound) - Math.max(0, leftBound);
        } else {
          const maxHalf = Math.min(leftAllow, rightAllow);
          cap = maxHalf * 2;
        }
        const boundedCap = Math.min(item.natW, Math.max(effMinW, cap));
        item.w = Math.min(item.natW, Math.max(effMinW, Math.floor(boundedCap)));
      } else {
        const startLeft = Math.max(0, item.anchorX - 2);
        const next = items[i + 1];
        let rightLimit = trackW;
        if (next) {
          const nextReserve = next.isMarker ? (next.anchorX - effMinW / 2) : (next.anchorX - 2);
          rightLimit = nextReserve - effGap;
        }
        const avail = rightLimit - startLeft;
        item.w = Math.min(item.natW, Math.max(effMinW, Math.floor(avail)));
      }
    }

    // Stage B: Apply maxWidth when shrunk and re-measure rendered width for real browser precision
    for (const item of items) {
      if (item.w < item.natW) {
        item.el.style.maxWidth = `${Math.round(item.w)}px`;
        const r = item.el.getBoundingClientRect?.();
        if (r && Number.isFinite(r.width) && r.width > 0) {
          item.w = r.width;
        }
      }
      const desiredLeft = item.isMarker ? (item.anchorX - item.w / 2) : (item.anchorX - 2);
      item.left = clamp(desiredLeft, 0, Math.max(0, trackW - item.w));
    }

    // Stage C: If total widths + gaps exceed trackW, shrink widest chips down to effMinW
    const maxSumW = Math.max(n, trackW - Math.max(0, n - 1) * effGap);
    let sumW = 0;
    for (const item of items) sumW += item.w;
    let guard = n * 4;
    while (sumW > maxSumW + 0.01 && guard-- > 0) {
      let widest = null;
      for (const item of items) {
        if (item.w > effMinW + 0.01 && (!widest || item.w > widest.w)) {
          widest = item;
        }
      }
      if (!widest) break;
      const excess = sumW - maxSumW;
      const nextW = Math.max(effMinW, Math.floor(widest.w - Math.min(excess, widest.w - effMinW)));
      widest.el.style.maxWidth = `${Math.round(nextW)}px`;
      const r = widest.el.getBoundingClientRect?.();
      const measuredW = r && Number.isFinite(r.width) && r.width > 0 ? Math.min(r.width, widest.w) : nextW;
      if (measuredW >= widest.w - 0.01) {
        sumW -= (widest.w - nextW);
        widest.w = nextW;
      } else {
        sumW -= (widest.w - measuredW);
        widest.w = measuredW;
      }
    }

    // Stage D: Monotonic left-to-right pass so no chip overlaps its predecessor
    for (let i = 0; i < n; i++) {
      const minLeft = i === 0 ? 0 : (items[i - 1].left + items[i - 1].w + effGap);
      if (items[i].left < minLeft) {
        items[i].left = minLeft;
      }
    }

    // Stage E: Monotonic right-to-left pass so no chip overflows trackW
    for (let i = n - 1; i >= 0; i--) {
      const maxLeft = i === n - 1
        ? (trackW - items[i].w)
        : (items[i + 1].left - effGap - items[i].w);
      if (items[i].left > maxLeft) {
        items[i].left = Math.max(0, maxLeft);
      }
    }

    // Stage F: Write CSS anchor left% matching .fm-wf-marker (-50%) and .fm-wf-pin (-2px)
    for (const item of items) {
      const cssAnchorX = item.isMarker ? (item.left + item.w / 2) : (item.left + 2);
      item.el.style.left = `${(cssAnchorX / trackW) * 100}%`;
    }
  }

  _bindMarkerDrag(pill, name, initialTime, locked) {
    const onPointerDown = (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      if (locked) {
        const fps = Math.max(1, this.getFps() || 60);
        const maxFrame = Math.max(0, (this.getDurationInFrames() || 1) - 1);
        this.onSeek(clampInt(Math.round(initialTime * fps), 0, maxFrame));
        return;
      }

      try {
        pill.setPointerCapture?.(e.pointerId);
      } catch {
        // synthetic PointerEvent fallback
      }

      const startTime = Number(pill.dataset.markerTime);
      const origTime = Number.isFinite(startTime) ? startTime : initialTime;
      const dragDurationSec = Math.max(1e-6, this.getDurationSec() || 1);
      const computeDragTime = (clientX) => {
        const rect = this.markerTrack.getBoundingClientRect();
        const fps = Math.max(1, this.getFps() || 60);
        if (!rect || rect.width <= 0) return origTime;
        const u = clamp((clientX - rect.left) / rect.width, 0, 1);
        const rawTime = u * dragDurationSec;
        return Math.max(0, Math.round(rawTime * fps) / fps);
      };
      this._markerDrag = {
        name,
        pill,
        origTime,
        lastTime: origTime,
        dragDurationSec,
        startX: e.clientX,
        moved: false,
      };
      pill.classList.add('is-dragging');
      this.onMarkerStart(name, origTime);

      const onMove = (ev) => {
        const drag = this._markerDrag;
        if (!drag || drag.name !== name) return;
        if (Math.abs(ev.clientX - drag.startX) >= 2) {
          drag.moved = true;
        }
        const snappedTime = computeDragTime(ev.clientX);
        if (Math.abs(snappedTime - drag.lastTime) < 1e-6 && !drag.moved) return;
        drag.moved = true;
        drag.lastTime = snappedTime;

        const effectiveRipple = ev.shiftKey ? !this.getRippleMode() : this.getRippleMode();
        this.onMarkerDrag(name, snappedTime, effectiveRipple);

        const dur = Math.max(1e-6, this.getDurationSec() || 1);
        const dragPct = clamp((snappedTime / dur) * 100, 0, 100);
        pill.dataset.markerTime = String(snappedTime);
        pill.dataset.anchorPct = String(dragPct);
        pill.style.left = `${dragPct}%`;
      };

      const onUp = (ev) => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);

        const drag = this._markerDrag;
        this._markerDrag = null;
        pill.classList.remove('is-dragging');
        try {
          pill.releasePointerCapture?.(ev.pointerId);
        } catch {
          // ignore
        }
        if (!drag) return;

        const finalTime = drag.moved ? computeDragTime(ev.clientX) : drag.lastTime;
        const effectiveRipple = ev.shiftKey ? !this.getRippleMode() : this.getRippleMode();
        if (drag.moved || Math.abs(finalTime - drag.origTime) > 1e-6) {
          this.onMarkerCommit(name, finalTime, effectiveRipple);
        } else {
          const fps = Math.max(1, this.getFps() || 60);
          const maxFrame = Math.max(0, (this.getDurationInFrames() || 1) - 1);
          this.onSeek(clampInt(Math.round(drag.origTime * fps), 0, maxFrame));
        }
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    };

    pill.addEventListener('pointerdown', onPointerDown);
  }

  draw() {
    const ctx = this.ctx;
    if (!ctx) return;

    const W = this.canvas.width;
    const H = this.canvas.height;
    if (W <= 0 || H <= 0) return;

    const dpr = W / Math.max(1, this._cssWidth);
    const midY = H * 0.5;
    const maxAmp = H * 0.44;

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#060608';
    ctx.fillRect(0, 0, W, H);

    // Baseline
    ctx.fillStyle = '#27272A';
    ctx.fillRect(0, Math.round(midY - 0.5 * dpr), W, Math.max(1, Math.round(dpr)));

    const maxFrame = Math.max(0, (this.getDurationInFrames() || 1) - 1);
    const curFrame = clampInt(this.getCurrentFrame(), 0, maxFrame);
    const progressU = maxFrame > 0 ? curFrame / maxFrame : 0;
    const playheadX = progressU * W;

    const peaks = this.peaks;
    const buckets = peaks?.buckets ?? 0;
    if (peaks && buckets > 0 && Array.isArray(peaks.min) && Array.isArray(peaks.max)) {
      const minArr = peaks.min;
      const maxArr = peaks.max;
      const voiceArr = Array.isArray(peaks.voiceRms) ? peaks.voiceRms : null;
      const stepX = W / buckets;
      const barW = Math.max(1, stepX - 0.5 * dpr);

      for (let b = 0; b < buckets; b++) {
        const x = b * stepX;
        const lo = clamp(Number(minArr[b]) || 0, -1, 1);
        const hi = clamp(Number(maxArr[b]) || 0, -1, 1);
        const topY = midY - hi * maxAmp;
        const botY = midY - lo * maxAmp;
        const barH = Math.max(1 * dpr, botY - topY);

        ctx.fillStyle = x <= playheadX ? '#EAB308' : '#52525B';
        ctx.fillRect(x, topY, barW, barH);

        if (voiceArr) {
          const vRms = clamp(Number(voiceArr[b]) || 0, 0, 1);
          if (vRms > 0.002) {
            const vH = Math.max(2 * dpr, vRms * maxAmp * 1.8);
            ctx.save();
            ctx.globalAlpha = 0.35;
            ctx.fillStyle = '#60A5FA';
            ctx.fillRect(x, midY - vH * 0.5, barW, vH);
            ctx.restore();
          }
        }
      }
    }

    // Playhead vertical cursor (1.5px CSS equivalent)
    const cursorX = clamp(playheadX, 0, Math.max(0, W - 1.5 * dpr));
    ctx.fillStyle = '#EAB308';
    ctx.fillRect(cursorX, 0, Math.max(1.5, 1.5 * dpr), H);
  }

  dispose() {
    if (this._ro) {
      this._ro.disconnect();
      this._ro = null;
    }
    this.canvas.removeEventListener('pointerdown', this._onCanvasPointerDown);
    window.removeEventListener('resize', this._onWindowResize);
    window.removeEventListener('pointermove', this._onCanvasPointerMove);
    window.removeEventListener('pointerup', this._onCanvasPointerUp);
    window.removeEventListener('pointercancel', this._onCanvasPointerUp);
  }
}

export default {
  computeWaveformPeaks,
  WaveformStripController,
};

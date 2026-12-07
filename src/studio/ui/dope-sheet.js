/**
 * Fremion Browser Studio v3 — Interactive DopeSheet Strip
 *
 * Pure browser ESM, zero external URLs, zero Math.random/Date.now, zero legacy serif fonts.
 * Displays synchronized Tweens, VO Beats / Markers, and CameraJourney Flight/Dwell rows
 * with click-to-seek and drag-to-nudge persistence to `<scene>.timings.json`.
 */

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

export class DopeSheetController {
  constructor(opts = {}) {
    if (!opts.container || !opts.tracksEl) {
      throw new TypeError('DopeSheetController requires container and tracksEl');
    }
    this.container = opts.container;
    this.tracksEl = opts.tracksEl;
    this.toggleBtn = opts.toggleBtn ?? null;

    this.getDurationSec = opts.getDurationSec ?? (() => 1);
    this.getFps = opts.getFps ?? (() => 60);
    this.getCurrentFrame = opts.getCurrentFrame ?? (() => 0);
    this.getDurationInFrames = opts.getDurationInFrames ?? (() => 1);

    this.onSeek = opts.onSeek ?? (() => {});
    this.onSelectWaypoint = opts.onSelectWaypoint ?? (() => {});
    this.onNudgeStart = opts.onNudgeStart ?? (() => {});
    this.onNudgePreview = opts.onNudgePreview ?? (() => {});
    this.onNudgeCommit = opts.onNudgeCommit ?? (async () => {});

    this.tweens = [];
    this.beats = [];
    this.markers = [];
    this.waypoints = [];
    this.collapsed = Boolean(opts.collapsed ?? false);
    this._playheadEl = null;
    this._drag = null;
    this._activeDragCleanup = null;

    this._bindEvents();
    this.setCollapsed(this.collapsed);
  }

  _bindEvents() {
    this.toggleBtn?.addEventListener('click', () => {
      this.setCollapsed(!this.collapsed);
    });
  }

  setCollapsed(collapsed) {
    this.collapsed = Boolean(collapsed);
    this.tracksEl.hidden = this.collapsed;
    this.container.classList.toggle('is-collapsed', this.collapsed);
    if (this.toggleBtn) {
      this.toggleBtn.setAttribute('aria-expanded', String(!this.collapsed));
      this.toggleBtn.textContent = this.collapsed ? 'DopeSheet +' : 'DopeSheet −';
    }
  }

  setData({ tweens = [], beats = [], markers = [], waypoints = [] } = {}) {
    this.tweens = Array.isArray(tweens) ? tweens : [];
    this.beats = Array.isArray(beats) ? beats : [];
    this.markers = Array.isArray(markers) ? markers : [];
    this.waypoints = Array.isArray(waypoints) ? waypoints : [];
    this.render();
  }

  _buildRow(labelText, trackName) {
    const row = document.createElement('div');
    row.className = 'fm-ds-row';
    row.dataset.track = trackName;

    const label = document.createElement('div');
    label.className = 'fm-ds-label';
    label.textContent = nfc(labelText);

    const lane = document.createElement('div');
    lane.className = 'fm-ds-lane';

    row.appendChild(label);
    row.appendChild(lane);
    return { row, lane };
  }

  render() {
    if (typeof this._activeDragCleanup === 'function') {
      this._activeDragCleanup();
    }
    this._drag = null;
    this.tracksEl.textContent = '';
    const dur = Math.max(1e-6, this.getDurationSec() || 1);
    const fps = Math.max(1, this.getFps() || 60);
    const maxFrame = Math.max(0, (this.getDurationInFrames() || 1) - 1);

    const frag = document.createDocumentFragment();

    // 1. Tweens row
    const tweensRow = this._buildRow('Tweens', 'tweens');
    for (const tw of this.tweens) {
      const s = Number.isFinite(tw?.start) ? tw.start : 0;
      const e = Number.isFinite(tw?.end) ? Math.max(s, tw.end) : s;
      const leftPct = clamp((s / dur) * 100, 0, 99);
      const widthPct = clamp(((e - s) / dur) * 100, 1.2, 100 - leftPct);

      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'fm-ds-block fm-ds-tween';
      item.dataset.tweenOrder = String(tw.order ?? 0);
      item.style.left = `${leftPct}%`;
      item.style.width = `${widthPct}%`;
      item.title = `${nfc(tw.label || 'tween')} (${s.toFixed(2)}s–${e.toFixed(2)}s)`;
      item.textContent = nfc(tw.label || `#${tw.order}`);
      item.addEventListener('click', () => {
        this.onSeek(clampInt(Math.round(s * fps), 0, maxFrame));
      });
      tweensRow.lane.appendChild(item);
    }
    frag.appendChild(tweensRow.row);

    // 2. VO Beats & Markers row (supports click-to-seek + drag-to-nudge)
    const beatsRow = this._buildRow('Beats', 'beats');
    for (const b of this.beats) {
      const id = nfc(b?.id ?? '');
      if (!id) continue;
      const start = Number.isFinite(b.start) ? b.start : 0;
      const end = Number.isFinite(b.end) ? Math.max(start + 0.05, b.end) : start + 0.5;
      const leftPct = clamp((start / dur) * 100, 0, 99);
      const widthPct = clamp(((end - start) / dur) * 100, 1.5, 100 - leftPct);

      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'fm-ds-block fm-ds-beat';
      item.dataset.dsBeat = id;
      item.style.left = `${leftPct}%`;
      item.style.width = `${widthPct}%`;
      item.title = `${id} (${start.toFixed(2)}s–${end.toFixed(2)}s · drag to nudge)`;
      item.textContent = id;
      this._bindNudgeDrag(item, beatsRow.lane, {
        kind: 'beat',
        id,
        origStart: start,
        origEnd: end,
      });
      beatsRow.lane.appendChild(item);
    }

    for (const m of this.markers) {
      const name = nfc(m?.name ?? '');
      if (!name) continue;
      const time = Number.isFinite(m.time) ? m.time : 0;
      const locked = Boolean(m.locked);
      const leftPct = clamp((time / dur) * 100, 0, 100);

      const pin = document.createElement('button');
      pin.type = 'button';
      pin.className = `fm-ds-key${locked ? ' is-locked' : ''}`;
      pin.dataset.dsMarker = name;
      pin.style.left = `${leftPct}%`;
      pin.title = locked ? `${name} (${time.toFixed(2)}s, locked)` : `${name} (${time.toFixed(2)}s · drag to nudge)`;
      pin.textContent = '◆';
      this._bindNudgeDrag(pin, beatsRow.lane, {
        kind: 'marker',
        id: name,
        origTime: time,
        locked,
      });
      beatsRow.lane.appendChild(pin);
    }
    frag.appendChild(beatsRow.row);

    // 3. CameraJourney row
    const camRow = this._buildRow('Camera', 'camera');
    for (let i = 0; i < this.waypoints.length; i++) {
      const wp = this.waypoints[i];
      const next = this.waypoints[i + 1] ?? null;
      const at = Number.isFinite(wp?.at) ? wp.at : 0;
      const flightDur = Number.isFinite(wp?.flightDuration) ? Math.max(0, wp.flightDuration) : 0;
      const flightEnd = at + flightDur;
      const dwellEnd = next
        ? Math.max(flightEnd, Number.isFinite(next.at) ? next.at : flightEnd)
        : Math.max(flightEnd, flightEnd + (Number.isFinite(wp?.dwellDuration) ? wp.dwellDuration : 0));

      if (flightDur > 0.001) {
        const fLeft = clamp((at / dur) * 100, 0, 99);
        const fWidth = clamp((flightDur / dur) * 100, 1, 100 - fLeft);
        const fEl = document.createElement('button');
        fEl.type = 'button';
        fEl.className = 'fm-ds-block fm-ds-flight';
        fEl.dataset.dsWaypoint = nfc(wp.id);
        fEl.style.left = `${fLeft}%`;
        fEl.style.width = `${fWidth}%`;
        fEl.title = `${nfc(wp.id)} flight (${at.toFixed(2)}s–${flightEnd.toFixed(2)}s)`;
        fEl.textContent = '→';
        fEl.addEventListener('click', () => {
          this.onSelectWaypoint(wp);
          this.onSeek(clampInt(Math.round(at * fps), 0, maxFrame));
        });
        camRow.lane.appendChild(fEl);
      }

      const dwellSpan = Math.max(0.05, dwellEnd - flightEnd);
      const dLeft = clamp((flightEnd / dur) * 100, 0, 99);
      const dWidth = clamp((dwellSpan / dur) * 100, 1.5, 100 - dLeft);
      const dEl = document.createElement('button');
      dEl.type = 'button';
      dEl.className = 'fm-ds-block fm-ds-dwell';
      dEl.dataset.dsWaypoint = nfc(wp.id);
      dEl.style.left = `${dLeft}%`;
      dEl.style.width = `${dWidth}%`;
      dEl.title = `${nfc(wp.id)} dwell (${flightEnd.toFixed(2)}s–${dwellEnd.toFixed(2)}s)`;
      dEl.textContent = nfc(wp.id);
      dEl.addEventListener('click', () => {
        this.onSelectWaypoint(wp);
        this.onSeek(clampInt(Math.round(flightEnd * fps), 0, maxFrame));
      });
      camRow.lane.appendChild(dEl);
    }
    frag.appendChild(camRow.row);

    const playhead = document.createElement('div');
    playhead.className = 'fm-ds-playhead';
    playhead.setAttribute('aria-hidden', 'true');
    this._playheadEl = playhead;
    frag.appendChild(playhead);

    this.tracksEl.appendChild(frag);
    this.updatePlayhead();
  }

  _bindNudgeDrag(el, lane, info) {
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      const fps = Math.max(1, this.getFps() || 60);
      const dur = Math.max(1e-6, this.getDurationSec() || 1);
      const maxFrame = Math.max(0, (this.getDurationInFrames() || 1) - 1);

      if (info.locked) {
        this.onSeek(clampInt(Math.round(info.origTime * fps), 0, maxFrame));
        return;
      }

      try {
        el.setPointerCapture?.(e.pointerId);
      } catch {
        // synthetic PointerEvent fallback
      }

      if (typeof this._activeDragCleanup === 'function') {
        this._activeDragCleanup();
      }

      const startX = e.clientX;
      let moved = false;
      let lastDeltaSec = 0;

      const computeDeltaSec = (clientX) => {
        const rect = lane.getBoundingClientRect();
        if (!rect || rect.width <= 0) return null;
        const rawDelta = ((clientX - startX) / rect.width) * dur;
        return Math.round(rawDelta * fps) / fps;
      };

      const cleanupListeners = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        if (this._activeDragCleanup === cleanupListeners) {
          this._activeDragCleanup = null;
        }
      };

      const onMove = (ev) => {
        if (!moved && Math.abs(ev.clientX - startX) >= 3) {
          moved = true;
          this.onNudgeStart({ kind: info.kind, id: info.id });
        }
        if (!moved) return;
        const computed = computeDeltaSec(ev.clientX);
        const deltaSec = computed !== null ? computed : lastDeltaSec;
        lastDeltaSec = deltaSec;
        if (info.kind === 'beat') {
          const span = Math.max(0.05, info.origEnd - info.origStart);
          const nextStart = Math.max(0, info.origStart + deltaSec);
          const nextEnd = nextStart + span;
          el.style.left = `${clamp((nextStart / dur) * 100, 0, 99)}%`;
          this.onNudgePreview({ kind: 'beat', id: info.id, start: nextStart, end: nextEnd });
        } else {
          const nextTime = Math.max(0, info.origTime + deltaSec);
          el.style.left = `${clamp((nextTime / dur) * 100, 0, 100)}%`;
          this.onNudgePreview({ kind: 'marker', id: info.id, time: nextTime });
        }
      };

      const onUp = (ev) => {
        cleanupListeners();
        try {
          el.releasePointerCapture?.(ev.pointerId);
        } catch {
          // ignore
        }
        if (!moved) {
          const targetT = info.kind === 'beat' ? info.origStart : info.origTime;
          this.onSeek(clampInt(Math.round(targetT * fps), 0, maxFrame));
          return;
        }
        const computed = computeDeltaSec(ev.clientX);
        const deltaSec = computed !== null ? computed : lastDeltaSec;
        if (info.kind === 'beat') {
          const span = Math.max(0.05, info.origEnd - info.origStart);
          const nextStart = Math.max(0, info.origStart + deltaSec);
          this.onNudgeCommit({ kind: 'beat', id: info.id, start: nextStart, end: nextStart + span });
        } else {
          const nextTime = Math.max(0, info.origTime + deltaSec);
          this.onNudgeCommit({ kind: 'marker', id: info.id, time: nextTime });
        }
      };

      this._activeDragCleanup = cleanupListeners;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });
  }

  updatePlayhead(frameArg = null, totalFramesArg = null) {
    if (!this._playheadEl) return;
    const total = totalFramesArg ?? this.getDurationInFrames() ?? 1;
    const maxFrame = Math.max(0, total - 1);
    const cur = clampInt(frameArg ?? this.getCurrentFrame(), 0, maxFrame);
    const pct = maxFrame > 0 ? (cur / maxFrame) * 100 : 0;
    // Offset by label column (64px) -> CSS calc
    this._playheadEl.style.left = `calc(64px + (100% - 64px) * ${(pct / 100).toFixed(4)})`;
  }

  dispose() {
    if (typeof this._activeDragCleanup === 'function') {
      this._activeDragCleanup();
    }
    this._drag = null;
  }
}

export default {
  DopeSheetController,
};

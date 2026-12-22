/**
 * Fremion Browser Studio v3 — Interactive DopeSheet Strip
 *
 * Pure browser ESM, zero external URLs, zero Math.random/Date.now, zero legacy serif fonts.
 * Displays synchronized Tweens, VO Beats / Markers, and CameraJourney Flight/Dwell rows
 * with click-to-seek and drag-to-nudge persistence to `<scene>.timings.json`.
 */

import { t as studioT } from '/i18n.js';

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
    this._t = typeof opts.t === 'function' ? opts.t : studioT;

    this.tweens = [];
    this.beats = [];
    this.markers = [];
    this.waypoints = [];
    this.characterActions = [];
    this.collapsed = Boolean(opts.collapsed ?? false);
    this._playheadEl = null;
    this._drag = null;
    this._activeDragCleanup = null;
    this._ac = new AbortController();

    this._bindEvents();
    this.setCollapsed(this.collapsed);
  }

  _bindEvents() {
    this.toggleBtn?.addEventListener('click', () => {
      this.setCollapsed(!this.collapsed);
    }, { signal: this._ac.signal });
  }

  setCollapsed(collapsed) {
    this.collapsed = Boolean(collapsed);
    this.tracksEl.hidden = this.collapsed;
    this.container.classList.toggle('is-collapsed', this.collapsed);
    if (this.toggleBtn) {
      this.toggleBtn.setAttribute('aria-expanded', String(!this.collapsed));
      this.toggleBtn.textContent = this.collapsed ? nfc(this._t('dope.toggleShow')) : nfc(this._t('dope.toggleHide'));
    }
  }

  refreshI18n() {
    if (this.toggleBtn) {
      this.toggleBtn.textContent = this.collapsed ? nfc(this._t('dope.toggleShow')) : nfc(this._t('dope.toggleHide'));
    }
    this.render();
  }

  setData({ tweens = [], beats = [], markers = [], waypoints = [], characterActions = [] } = {}) {
    this.tweens = Array.isArray(tweens) ? tweens : [];
    this.beats = Array.isArray(beats) ? beats : [];
    this.markers = Array.isArray(markers) ? markers : [];
    this.waypoints = Array.isArray(waypoints) ? waypoints : [];
    this.characterActions = Array.isArray(characterActions) ? characterActions : [];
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
    const tweensRow = this._buildRow(this._t('dope.tweens'), 'tweens');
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
    const beatsRow = this._buildRow(this._t('dope.beats'), 'beats');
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
    const camRow = this._buildRow(this._t('dope.camera'), 'camera');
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

    // 4. Character Actions row (footLock ticks, expression beat indicators, drag-to-nudge)
    if (this.characterActions.length > 0) {
      const actionsRow = this._buildRow(this._t('dope.actions'), 'character-actions');
      for (let i = 0; i < this.characterActions.length; i++) {
        const act = this.characterActions[i];
        const actId = nfc(act?.id || act?.label || `action_${i}`);
        const rigId = nfc(act?.rigId ?? '');
        const label = nfc(act?.label || actId);
        const start = Number.isFinite(act?.start) ? act.start : 0;
        const end = Number.isFinite(act?.end) ? Math.max(start + 0.05, act.end) : start + 0.5;
        const leftPct = clamp((start / dur) * 100, 0, 99);
        const widthPct = clamp(((end - start) / dur) * 100, 1.5, 100 - leftPct);

        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'fm-ds-block fm-ds-char-action';
        item.dataset.dsCharAction = actId;
        if (rigId) item.dataset.rigId = rigId;
        if (Number.isInteger(act?.actionIndex)) {
          item.dataset.actionIndex = String(act.actionIndex);
        }
        if (Number.isInteger(act?.actionOrder)) {
          item.dataset.actionOrder = String(act.actionOrder);
        }
        item.style.left = `${leftPct}%`;
        item.style.width = `${widthPct}%`;
        item.title = `${label} (${start.toFixed(2)}s–${end.toFixed(2)}s · drag to nudge)`;
        item.textContent = label;
        this._bindNudgeDrag(item, actionsRow.lane, {
          kind: 'characterAction',
          id: actId,
          rigId,
          actionIndex: act?.actionIndex ?? null,
          actionOrder: act?.actionOrder ?? null,
          origStart: start,
          origEnd: end,
        });
        actionsRow.lane.appendChild(item);

        // footLock contact ticks
        if (act?.footLock && typeof act.footLock === 'object') {
          for (const side of ['left', 'right']) {
            const wins = Array.isArray(act.footLock[side]) ? act.footLock[side] : [];
            for (const win of wins) {
              const t0 = Array.isArray(win) ? win[0] : (win?.t0 ?? win?.start);
              const t1 = Array.isArray(win) ? win[1] : (win?.t1 ?? win?.end);
              if (!Number.isFinite(t0) || !Number.isFinite(t1)) continue;
              const flLeft = clamp((t0 / dur) * 100, 0, 99.5);
              const flWidth = clamp(((Math.max(t0, t1) - t0) / dur) * 100, 0.5, 100 - flLeft);
              const tick = document.createElement('span');
              tick.className = `fm-ds-footlock fm-ds-footlock-${side}`;
              tick.dataset.dsFootlock = side;
              tick.dataset.dsParentAction = actId;
              tick.dataset.origLeftPct = String(flLeft);
              tick.style.left = `${flLeft}%`;
              tick.style.width = `${flWidth}%`;
              tick.title = `footLock ${side} (${t0.toFixed(2)}s–${t1.toFixed(2)}s)`;
              actionsRow.lane.appendChild(tick);
            }
          }
        }

        // Expression beat indicators
        const exprBeats = Array.isArray(act?.expressionBeats) ? act.expressionBeats : [];
        for (const eb of exprBeats) {
          const ebTime = Number.isFinite(eb?.time) ? eb.time : (Number.isFinite(eb?.t) ? eb.t : null);
          const exprName = nfc(eb?.expression ?? '');
          if (ebTime === null || !exprName) continue;
          const ebLeft = clamp((ebTime / dur) * 100, 0, 100);
          const marker = document.createElement('span');
          marker.className = 'fm-ds-expr-tick';
          marker.dataset.dsExpression = exprName;
          marker.dataset.dsParentAction = actId;
          marker.dataset.origLeftPct = String(ebLeft);
          marker.style.left = `${ebLeft}%`;
          marker.title = `expr: ${exprName} @ ${ebTime.toFixed(2)}s`;
          marker.textContent = '•';
          actionsRow.lane.appendChild(marker);
        }
      }
      frag.appendChild(actionsRow.row);
    }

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
        if (info.kind === 'beat' || info.kind === 'characterAction') {
          const span = Math.max(0.05, info.origEnd - info.origStart);
          const nextStart = Math.max(0, info.origStart + deltaSec);
          const nextEnd = nextStart + span;
          el.style.left = `${clamp((nextStart / dur) * 100, 0, 99)}%`;
          if (info.kind === 'characterAction') {
            const actualDeltaPct = ((nextStart - info.origStart) / dur) * 100;
            for (const sub of lane.querySelectorAll('[data-ds-parent-action]')) {
              if (sub.dataset.dsParentAction !== info.id) continue;
              const basePct = Number(sub.dataset.origLeftPct);
              if (Number.isFinite(basePct)) {
                const maxPct = sub.classList.contains('fm-ds-footlock') ? 99.5 : 100;
                sub.style.left = `${clamp(basePct + actualDeltaPct, 0, maxPct)}%`;
              }
            }
          }
          this.onNudgePreview({
            kind: info.kind,
            id: info.id,
            ...(info.rigId ? { rigId: info.rigId } : {}),
            ...(info.actionIndex !== undefined && info.actionIndex !== null ? { actionIndex: info.actionIndex } : {}),
            ...(info.actionOrder !== undefined && info.actionOrder !== null ? { actionOrder: info.actionOrder } : {}),
            start: nextStart,
            end: nextEnd,
            deltaSec: nextStart - info.origStart,
          });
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
          const targetT = (info.kind === 'beat' || info.kind === 'characterAction')
            ? info.origStart
            : info.origTime;
          this.onSeek(clampInt(Math.round(targetT * fps), 0, maxFrame));
          return;
        }
        const computed = computeDeltaSec(ev.clientX);
        const deltaSec = computed !== null ? computed : lastDeltaSec;
        if (info.kind === 'beat' || info.kind === 'characterAction') {
          const span = Math.max(0.05, info.origEnd - info.origStart);
          const nextStart = Math.max(0, info.origStart + deltaSec);
          this.onNudgeCommit({
            kind: info.kind,
            id: info.id,
            ...(info.rigId ? { rigId: info.rigId } : {}),
            ...(info.actionIndex !== undefined && info.actionIndex !== null ? { actionIndex: info.actionIndex } : {}),
            ...(info.actionOrder !== undefined && info.actionOrder !== null ? { actionOrder: info.actionOrder } : {}),
            start: nextStart,
            end: nextStart + span,
            deltaSec: nextStart - info.origStart,
          });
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
    // Offset by label column (--fm-ds-label-w) -> CSS calc
    this._playheadEl.style.left = `calc(var(--fm-ds-label-w, 92px) + (100% - var(--fm-ds-label-w, 92px)) * ${(pct / 100).toFixed(4)})`;
  }

  dispose() {
    this._ac.abort();
    if (typeof this._activeDragCleanup === 'function') {
      this._activeDragCleanup();
    }
    this._drag = null;
  }
}

export default {
  DopeSheetController,
};

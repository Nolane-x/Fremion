/**
 * Fremion Wave 11 Milestone 4 (`ADR-052`) — Direct Timeline CRUD UI (`Beat` / `Chapter` / `Marker`)
 *
 * Pure browser ESM, zero Node built-in imports, zero unseeded RNG, zero wall-clock timers, zero legacy serif fonts,
 * zero external URLs, zero unsafe DOM sinks, strict NFC normalization on all text.
 */

import { EASINGS } from '/src/index.js';
import { t as studioT, normalizeNfc } from '/i18n.js';

export const OBSIDIAN_MARKER_COLORS = Object.freeze([
  '#EAB308',
  '#60A5FA',
  '#F87171',
  '#14B8A6',
  '#F5F5F7',
]);

const VALID_COLOR_SET = new Set(OBSIDIAN_MARKER_COLORS);
const REAL_EASING_NAMES = Object.freeze(Object.keys(EASINGS));
const REAL_EASING_SET = new Set(REAL_EASING_NAMES);

const MAX_LABEL_LEN = 160;
const MAX_NOTE_LEN = 2000;
const MAX_DELETE_IDS = 500;
const DEFAULT_SPAN_SEC = 2.0;

function nfc(val) {
  if (val === undefined || val === null) return '';
  return normalizeNfc(val);
}

function round3(v) {
  if (!Number.isFinite(v)) return 0;
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
}

function cloneJson(val) {
  if (val === undefined || val === null) return val;
  return JSON.parse(JSON.stringify(val));
}

function normalizeColor(raw) {
  if (typeof raw !== 'string') return '';
  const up = raw.trim().toUpperCase();
  return VALID_COLOR_SET.has(up) ? up : '';
}

function parseFiniteNumber(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return NaN;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}

function isImeEvent(ev) {
  return Boolean(ev?.isComposing) || ev?.keyCode === 229;
}

function getFocusableElements(root) {
  if (!root || typeof root.querySelectorAll !== 'function') return [];
  const selector = [
    'button:not([disabled])',
    'input:not([disabled])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
  ].join(', ');
  const out = [];
  for (const el of root.querySelectorAll(selector)) {
    if (el.hidden) continue;
    if (typeof el.getClientRects === 'function' && el.getClientRects().length === 0) continue;
    out.push(el);
  }
  return out;
}

function markerKey(m) {
  return nfc(m?.name ?? m?.label ?? '').trim();
}

function beatKey(b) {
  if (b?.id !== undefined && b?.id !== null && String(b.id).trim() !== '') {
    return nfc(b.id).trim();
  }
  return nfc(b?.name ?? '').trim();
}

function chapterKey(ch) {
  return nfc(ch?.title ?? ch?.label ?? '').trim();
}

function normalizeSidecarShape(rawSidecar, fallbackFps) {
  const base = rawSidecar && typeof rawSidecar === 'object' ? cloneJson(rawSidecar) : {};
  const fps = Number.isFinite(base.fps) && base.fps > 0 ? base.fps : fallbackFps;
  const markers = Array.isArray(base.markers)
    ? base.markers.filter((m) => m && typeof m === 'object')
    : (base.markers && typeof base.markers === 'object'
        ? Object.entries(base.markers).map(([k, v]) => {
            if (v && typeof v === 'object') return { ...v, name: nfc(k).trim() };
            return { name: nfc(k).trim(), time: Number(v) };
          })
        : []);
  const beats = Array.isArray(base.beats)
    ? base.beats.filter((b) => b && typeof b === 'object')
    : [];
  const chapters = Array.isArray(base.chapters)
    ? base.chapters.filter((ch) => ch && typeof ch === 'object')
    : [];
  const deletedMarkers = Array.isArray(base.deletedMarkers)
    ? base.deletedMarkers.map((s) => nfc(s).trim()).filter(Boolean)
    : [];
  const deletedBeats = Array.isArray(base.deletedBeats)
    ? base.deletedBeats.map((s) => nfc(s).trim()).filter(Boolean)
    : [];
  const deletedChapters = Array.isArray(base.deletedChapters)
    ? base.deletedChapters.map((s) => nfc(s).trim()).filter(Boolean)
    : [];

  const out = {
    ...base,
    version: 1,
    fps,
    markers,
    beats,
    chapters,
    deletedMarkers,
    deletedBeats,
    deletedChapters,
  };
  if (Array.isArray(base.tweens)) out.tweens = base.tweens;
  if (Array.isArray(base.voiceTracks)) out.voiceTracks = base.voiceTracks;
  return out;
}

function finalizeSidecar(sidecar) {
  const out = {
    ...sidecar,
    version: 1,
  };
  if (Array.isArray(out.deletedMarkers) && out.deletedMarkers.length === 0) delete out.deletedMarkers;
  if (Array.isArray(out.deletedBeats) && out.deletedBeats.length === 0) delete out.deletedBeats;
  if (Array.isArray(out.deletedChapters) && out.deletedChapters.length === 0) delete out.deletedChapters;
  return out;
}

function addUniqueId(list, rawId) {
  const id = nfc(rawId).trim();
  if (!id) return list;
  const next = Array.isArray(list) ? list.filter((x) => nfc(x).trim() !== id) : [];
  next.push(id);
  return next.slice(-MAX_DELETE_IDS);
}

function removeId(list, rawId) {
  const id = nfc(rawId).trim();
  if (!id || !Array.isArray(list)) return [];
  return list.filter((x) => nfc(x).trim() !== id);
}

function resolveChapterDuration(ch, allChapters) {
  const start = Number.isFinite(ch?.time) ? ch.time : 0;
  if (Number.isFinite(ch?.end) && ch.end > start) return round3(ch.end - start);
  if (Number.isFinite(ch?.duration) && ch.duration > 0) return round3(ch.duration);
  const idx = allChapters.indexOf(ch);
  if (idx >= 0 && idx < allChapters.length - 1) {
    const nextStart = Number.isFinite(allChapters[idx + 1]?.time) ? allChapters[idx + 1].time : start;
    if (nextStart > start) return round3(nextStart - start);
  }
  return DEFAULT_SPAN_SEC;
}

export class TimelineEditorController {
  constructor(opts = {}) {
    this.hostBarEl = opts.hostBarEl ?? null;
    this.dockHeaderEl = opts.dockHeaderEl ?? null;
    this.panelRegistry = opts.panelRegistry ?? null;
    this._t = typeof opts.t === 'function' ? opts.t : studioT;

    this.getSceneContext = opts.getSceneContext ?? (() => ({}));
    this.onSeek = typeof opts.onSeek === 'function' ? opts.onSeek : () => {};
    this.onCommitTimings = typeof opts.onCommitTimings === 'function'
      ? opts.onCommitTimings
      : async () => { throw new Error('Timings commit handler not configured'); };
    this.onStatus = typeof opts.onStatus === 'function' ? opts.onStatus : () => {};

    this.isPanelOpen = false;
    this.isPopoverOpen = false;
    this._composing = false;
    this._busy = false;
    this._mode = null; // { kind: 'marker'|'chapter'|'beat', isNew: boolean, origKey: string, origin: string }
    this._selectedColor = '';
    this._prevFocus = null;
    this._panelPrevFocus = null;
    this._serverError = '';
    this._ac = new AbortController();

    this._buildDom();
    this._bindEvents();
    this._registerPanel();
    this.refreshI18n();
  }

  _buildDom() {
    // 1. Compact trigger controls inside #timeline-dock-header
    this.dockHeader = this.dockHeaderEl || document.getElementById('timeline-dock-header');
    if (this.dockHeader) {
      this.dockHeader.textContent = '';
      this.dockHeader.setAttribute('role', 'toolbar');
      this.dockHeader.setAttribute('aria-label', this._t('tlEditor.dockAria'));

      const addGroup = document.createElement('div');
      addGroup.className = 'fm-tl-dock-group';

      this.addBeatBtn = this._makeHeaderBtn('timeline-add-beat-btn', 'fm-tl-dock-btn', () => {
        this.openAdd('beat', this.addBeatBtn);
      });
      this.addChapterBtn = this._makeHeaderBtn('timeline-add-chapter-btn', 'fm-tl-dock-btn', () => {
        this.openAdd('chapter', this.addChapterBtn);
      });
      this.addMarkerBtn = this._makeHeaderBtn('timeline-add-marker-btn', 'fm-tl-dock-btn', () => {
        this.openAdd('marker', this.addMarkerBtn);
      });

      addGroup.appendChild(this.addBeatBtn);
      addGroup.appendChild(this.addChapterBtn);
      addGroup.appendChild(this.addMarkerBtn);

      this.toggleBtn = this._makeHeaderBtn('timeline-editor-toggle-btn', 'fm-tl-dock-btn fm-tl-dock-toggle', () => {
        this.togglePanel(this.toggleBtn);
      });
      this.toggleBtn.setAttribute('aria-expanded', 'false');
      this.toggleBtn.setAttribute('aria-controls', 'timeline-editor-panel');

      this.dockHeader.appendChild(addGroup);
      this.dockHeader.appendChild(this.toggleBtn);
    }

    // 2. Floating Obsidian list drawer (#timeline-editor-panel)
    this.panelEl = document.createElement('section');
    this.panelEl.id = 'timeline-editor-panel';
    this.panelEl.className = 'fm-tl-editor-panel';
    this.panelEl.hidden = true;
    this.panelEl.setAttribute('role', 'region');
    this.panelEl.setAttribute('aria-label', this._t('tlEditor.panelAria'));

    const pHeader = document.createElement('div');
    pHeader.className = 'fm-tl-editor-header';
    this.panelTitleEl = document.createElement('span');
    this.panelTitleEl.className = 'fm-panel-heading';
    this.panelCloseBtn = document.createElement('button');
    this.panelCloseBtn.id = 'timeline-editor-close-btn';
    this.panelCloseBtn.type = 'button';
    this.panelCloseBtn.className = 'fm-btn fm-btn-xs';
    this.panelCloseBtn.addEventListener('click', () => this.closePanel());
    pHeader.appendChild(this.panelTitleEl);
    pHeader.appendChild(this.panelCloseBtn);

    this.originHintEl = document.createElement('div');
    this.originHintEl.className = 'fm-tl-origin-hint';

    this.panelBodyEl = document.createElement('div');
    this.panelBodyEl.className = 'fm-tl-editor-body';

    this.panelEl.appendChild(pHeader);
    this.panelEl.appendChild(this.originHintEl);
    this.panelEl.appendChild(this.panelBodyEl);
    document.body.appendChild(this.panelEl);

    // 3. Inline Obsidian CRUD Popover (#timeline-crud-popover) inside click-catching modal backdrop
    this.backdropEl = document.createElement('div');
    this.backdropEl.id = 'timeline-crud-backdrop';
    this.backdropEl.className = 'fm-tl-crud-backdrop';
    this.backdropEl.hidden = true;
    this.backdropEl.addEventListener('click', (ev) => {
      if (ev.target === this.backdropEl && !this._busy) {
        this.closePopover();
      }
    });

    this.popoverEl = document.createElement('section');
    this.popoverEl.id = 'timeline-crud-popover';
    this.popoverEl.className = 'fm-tl-crud-popover';
    this.popoverEl.hidden = true;
    this.popoverEl.setAttribute('role', 'dialog');
    this.popoverEl.setAttribute('aria-modal', 'true');
    this.popoverEl.setAttribute('aria-labelledby', 'tl-crud-title');

    const popHeader = document.createElement('div');
    popHeader.className = 'fm-tl-crud-header';
    const titleWrap = document.createElement('div');
    titleWrap.className = 'fm-tl-crud-title-wrap';
    this.popTitleEl = document.createElement('h3');
    this.popTitleEl.id = 'tl-crud-title';
    this.popTitleEl.className = 'fm-tl-crud-title';
    this.popOriginBadge = document.createElement('span');
    this.popOriginBadge.id = 'tl-crud-origin-badge';
    this.popOriginBadge.className = 'fm-tl-origin-badge';
    this.popLockedBadge = document.createElement('span');
    this.popLockedBadge.id = 'tl-crud-locked-badge';
    this.popLockedBadge.className = 'fm-tl-locked-badge';
    this.popLockedBadge.hidden = true;
    titleWrap.appendChild(this.popTitleEl);
    titleWrap.appendChild(this.popOriginBadge);
    titleWrap.appendChild(this.popLockedBadge);

    this.popCloseBtn = document.createElement('button');
    this.popCloseBtn.id = 'tl-crud-close-btn';
    this.popCloseBtn.type = 'button';
    this.popCloseBtn.className = 'fm-btn fm-btn-xs';
    this.popCloseBtn.addEventListener('click', () => this.closePopover());
    popHeader.appendChild(titleWrap);
    popHeader.appendChild(this.popCloseBtn);

    this.formEl = document.createElement('form');
    this.formEl.id = 'tl-crud-form';
    this.formEl.className = 'fm-tl-crud-form';
    this.formEl.noValidate = true;

    // Name / Title / Beat ID field
    this.nameLabelEl = document.createElement('label');
    this.nameLabelEl.className = 'fm-tl-field';
    this.nameLabelEl.htmlFor = 'tl-crud-name';
    this.nameLabelText = document.createElement('span');
    this.nameLabelText.className = 'fm-tl-field-label';
    this.nameInput = document.createElement('input');
    this.nameInput.id = 'tl-crud-name';
    this.nameInput.type = 'text';
    this.nameInput.className = 'fm-tl-input';
    this.nameInput.autocomplete = 'off';
    this.nameInput.spellcheck = false;
    this.nameInput.maxLength = MAX_LABEL_LEN + 20;
    this.nameLabelEl.appendChild(this.nameLabelText);
    this.nameLabelEl.appendChild(this.nameInput);

    // Marker Time (s) <-> Frame (f) row
    this.markerTimeRow = document.createElement('div');
    this.markerTimeRow.className = 'fm-tl-grid-2';
    this.timeSecLabel = this._makeNumField('tl-crud-time-sec', '0.01', '0');
    this.frameLabel = this._makeNumField('tl-crud-frame', '1', '0');
    this.timeSecInput = this.timeSecLabel.querySelector('input');
    this.frameInput = this.frameLabel.querySelector('input');
    this.markerTimeRow.appendChild(this.timeSecLabel);
    this.markerTimeRow.appendChild(this.frameLabel);

    // Chapter / Beat Start (s) / Duration (s) / End (s) row
    this.spanRow = document.createElement('div');
    this.spanRow.className = 'fm-tl-grid-3';
    this.startSecLabel = this._makeNumField('tl-crud-start-sec', '0.01', '0');
    this.durationSecLabel = this._makeNumField('tl-crud-duration-sec', '0.01', '0.01');
    this.endSecLabel = this._makeNumField('tl-crud-end-sec', '0.01', '0.01');
    this.startSecInput = this.startSecLabel.querySelector('input');
    this.durationSecInput = this.durationSecLabel.querySelector('input');
    this.endSecInput = this.endSecLabel.querySelector('input');
    this.spanRow.appendChild(this.startSecLabel);
    this.spanRow.appendChild(this.durationSecLabel);
    this.spanRow.appendChild(this.endSecLabel);

    // Beat Easing selector (populated strictly from EASINGS in src/core/easing.js)
    this.easeField = document.createElement('label');
    this.easeField.className = 'fm-tl-field';
    this.easeField.htmlFor = 'tl-crud-ease';
    this.easeLabelText = document.createElement('span');
    this.easeLabelText.className = 'fm-tl-field-label';
    this.easeSelect = document.createElement('select');
    this.easeSelect.id = 'tl-crud-ease';
    this.easeSelect.className = 'fm-select fm-tl-select';
    this._populateEaseOptions();
    this.easeField.appendChild(this.easeLabelText);
    this.easeField.appendChild(this.easeSelect);

    // Beat optional Chapter field
    this.chapterField = document.createElement('label');
    this.chapterField.className = 'fm-tl-field';
    this.chapterField.htmlFor = 'tl-crud-chapter';
    this.chapterLabelText = document.createElement('span');
    this.chapterLabelText.className = 'fm-tl-field-label';
    this.chapterInput = document.createElement('input');
    this.chapterInput.id = 'tl-crud-chapter';
    this.chapterInput.type = 'text';
    this.chapterInput.className = 'fm-tl-input';
    this.chapterInput.autocomplete = 'off';
    this.chapterInput.spellcheck = false;
    this.chapterField.appendChild(this.chapterLabelText);
    this.chapterField.appendChild(this.chapterInput);

    // Marker Color Swatches (Obsidian palette only)
    this.colorField = document.createElement('div');
    this.colorField.className = 'fm-tl-field';
    this.colorLabelText = document.createElement('span');
    this.colorLabelText.className = 'fm-tl-field-label';
    this.swatchRow = document.createElement('div');
    this.swatchRow.className = 'fm-tl-swatch-row';
    this._swatchButtons = [];
    const noneSwatch = document.createElement('button');
    noneSwatch.type = 'button';
    noneSwatch.className = 'fm-tl-swatch fm-tl-swatch-none';
    noneSwatch.dataset.color = '';
    noneSwatch.textContent = '×';
    noneSwatch.addEventListener('click', () => this._selectColor(''));
    this.swatchRow.appendChild(noneSwatch);
    this._swatchButtons.push(noneSwatch);
    for (const hex of OBSIDIAN_MARKER_COLORS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'fm-tl-swatch';
      btn.dataset.color = hex;
      btn.style.backgroundColor = hex;
      btn.addEventListener('click', () => this._selectColor(hex));
      this.swatchRow.appendChild(btn);
      this._swatchButtons.push(btn);
    }
    this.colorField.appendChild(this.colorLabelText);
    this.colorField.appendChild(this.swatchRow);

    // Optional Note / Narration text
    this.noteField = document.createElement('label');
    this.noteField.className = 'fm-tl-field';
    this.noteField.htmlFor = 'tl-crud-note';
    this.noteLabelText = document.createElement('span');
    this.noteLabelText.className = 'fm-tl-field-label';
    this.noteInput = document.createElement('textarea');
    this.noteInput.id = 'tl-crud-note';
    this.noteInput.className = 'fm-tl-textarea';
    this.noteInput.rows = 2;
    this.noteField.appendChild(this.noteLabelText);
    this.noteField.appendChild(this.noteInput);

    // Inline error box
    this.errorEl = document.createElement('div');
    this.errorEl.id = 'tl-crud-error';
    this.errorEl.className = 'fm-tl-crud-error';
    this.errorEl.setAttribute('role', 'alert');
    this.errorEl.hidden = true;

    // Action footer
    const actionsRow = document.createElement('div');
    actionsRow.className = 'fm-tl-crud-actions';
    this.deleteBtn = document.createElement('button');
    this.deleteBtn.id = 'tl-crud-delete-btn';
    this.deleteBtn.type = 'button';
    this.deleteBtn.className = 'fm-btn fm-btn-danger fm-btn-xs';
    this.deleteBtn.hidden = true;

    const rightBtns = document.createElement('div');
    rightBtns.className = 'fm-tl-crud-actions-right';
    this.cancelBtn = document.createElement('button');
    this.cancelBtn.id = 'tl-crud-cancel-btn';
    this.cancelBtn.type = 'button';
    this.cancelBtn.className = 'fm-btn fm-btn-xs';
    this.saveBtn = document.createElement('button');
    this.saveBtn.id = 'tl-crud-save-btn';
    this.saveBtn.type = 'submit';
    this.saveBtn.className = 'fm-btn fm-btn-primary fm-btn-xs';

    rightBtns.appendChild(this.cancelBtn);
    rightBtns.appendChild(this.saveBtn);
    actionsRow.appendChild(this.deleteBtn);
    actionsRow.appendChild(rightBtns);

    this.formEl.appendChild(this.nameLabelEl);
    this.formEl.appendChild(this.markerTimeRow);
    this.formEl.appendChild(this.spanRow);
    this.formEl.appendChild(this.easeField);
    this.formEl.appendChild(this.chapterField);
    this.formEl.appendChild(this.colorField);
    this.formEl.appendChild(this.noteField);
    this.formEl.appendChild(this.errorEl);
    this.formEl.appendChild(actionsRow);

    this.popoverEl.appendChild(popHeader);
    this.popoverEl.appendChild(this.formEl);
    this.backdropEl.appendChild(this.popoverEl);
    document.body.appendChild(this.backdropEl);
  }

  _makeHeaderBtn(id, className, onClick) {
    const btn = document.createElement('button');
    btn.id = id;
    btn.type = 'button';
    btn.className = className;
    btn.addEventListener('click', onClick);
    return btn;
  }

  _makeNumField(id, step, min) {
    const label = document.createElement('label');
    label.className = 'fm-tl-field';
    label.htmlFor = id;
    const text = document.createElement('span');
    text.className = 'fm-tl-field-label';
    const input = document.createElement('input');
    input.id = id;
    input.type = 'number';
    input.className = 'fm-tl-input fm-tl-input-num';
    input.step = step;
    if (min !== undefined) input.min = min;
    label.appendChild(text);
    label.appendChild(input);
    return label;
  }

  _populateEaseOptions() {
    const prev = this.easeSelect.value;
    this.easeSelect.textContent = '';
    const defOpt = document.createElement('option');
    defOpt.value = '';
    defOpt.textContent = this._t('tlEditor.easeDefault');
    this.easeSelect.appendChild(defOpt);
    for (const name of REAL_EASING_NAMES) {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name;
      this.easeSelect.appendChild(opt);
    }
    if (prev && REAL_EASING_SET.has(prev)) {
      this.easeSelect.value = prev;
    } else {
      this.easeSelect.value = '';
    }
  }

  _registerPanel() {
    if (!this.panelRegistry || typeof this.panelRegistry.register !== 'function') return;
    if (this.panelRegistry.get('timeline-editor-panel')) return;
    this.panelRegistry.register({
      id: 'timeline-editor-panel',
      slot: 'stage-overlay',
      labelKey: 'tlEditor.panelTitle',
      order: 40,
      element: this.panelEl,
      tabButton: this.toggleBtn ?? null,
    });
  }

  _bindEvents() {
    const sig = { signal: this._ac.signal };

    for (const container of [this.panelEl, this.popoverEl]) {
      container.addEventListener('compositionstart', () => {
        this._composing = true;
      }, sig);
      container.addEventListener('compositionend', () => {
        this._composing = false;
        if (this.isPopoverOpen && this._mode && !this._busy) {
          this._syncActiveModeMetadata();
          this._syncPopoverLabels();
          this._validateForm();
        }
      }, sig);
    }

    this.nameInput.addEventListener('input', () => {
      this._serverError = '';
      this._validateForm();
    }, sig);
    this.chapterInput.addEventListener('input', () => {
      this._serverError = '';
      this._validateForm();
    }, sig);
    this.noteInput.addEventListener('input', () => {
      this._serverError = '';
      this._validateForm();
    }, sig);
    this.easeSelect.addEventListener('change', () => {
      this._serverError = '';
      this._validateForm();
    }, sig);

    // Marker bidirectional Time (s) <-> Frame (f)
    this.timeSecInput.addEventListener('input', () => {
      this._serverError = '';
      const fps = this._getFps();
      const val = parseFiniteNumber(this.timeSecInput.value);
      if (Number.isFinite(val) && val >= 0) {
        this.frameInput.value = String(Math.round(val * fps));
      }
      this._validateForm();
    }, sig);
    this.frameInput.addEventListener('input', () => {
      this._serverError = '';
      const fps = this._getFps();
      const val = parseFiniteNumber(this.frameInput.value);
      if (Number.isFinite(val) && val >= 0) {
        this.timeSecInput.value = String(round3(val / fps));
      }
      this._validateForm();
    }, sig);

    // Chapter / Beat bidirectional Start <-> Duration <-> End
    this.startSecInput.addEventListener('input', () => {
      this._serverError = '';
      const start = parseFiniteNumber(this.startSecInput.value);
      const dur = parseFiniteNumber(this.durationSecInput.value);
      if (Number.isFinite(start) && start >= 0 && Number.isFinite(dur) && dur > 0) {
        this.endSecInput.value = String(round3(start + dur));
      }
      this._validateForm();
    }, sig);
    this.durationSecInput.addEventListener('input', () => {
      this._serverError = '';
      const start = parseFiniteNumber(this.startSecInput.value);
      const dur = parseFiniteNumber(this.durationSecInput.value);
      if (Number.isFinite(start) && start >= 0 && Number.isFinite(dur) && dur > 0) {
        this.endSecInput.value = String(round3(start + dur));
      }
      this._validateForm();
    }, sig);
    this.endSecInput.addEventListener('input', () => {
      this._serverError = '';
      const start = parseFiniteNumber(this.startSecInput.value);
      const end = parseFiniteNumber(this.endSecInput.value);
      if (Number.isFinite(start) && start >= 0 && Number.isFinite(end)) {
        const diff = round3(end - start);
        this.durationSecInput.value = String(diff);
      }
      this._validateForm();
    }, sig);

    this.formEl.addEventListener('submit', (ev) => {
      ev.preventDefault();
      if (this._composing) return;
      this._handleSave().catch(() => {});
    }, sig);

    this.cancelBtn.addEventListener('click', () => this.closePopover(), sig);
    this.deleteBtn.addEventListener('click', () => {
      this._handleDelete().catch(() => {});
    }, sig);

    window.addEventListener('resize', () => {
      if (this.isPanelOpen) this._positionPanel();
      if (this.isPopoverOpen) this._positionPopover();
    }, sig);
  }

  _getFps() {
    const ctx = this.getSceneContext();
    const fps = Number(ctx?.fps ?? ctx?.timeline?.fps);
    return Number.isFinite(fps) && fps > 0 ? fps : 60;
  }

  _getPlayheadTimeSec() {
    const ctx = this.getSceneContext();
    const fps = this._getFps();
    const frame = Number(ctx?.currentFrame);
    return Number.isFinite(frame) && frame >= 0 ? round3(frame / fps) : 0;
  }

  _getOrigin(kind, key) {
    const normKey = nfc(key).trim();
    const ctx = this.getSceneContext();
    const sceneSet = kind === 'marker'
      ? ctx?.baseMarkerNames
      : (kind === 'beat' ? ctx?.baseBeatIds : ctx?.baseChapterTitles);
    const inScene = Boolean(sceneSet instanceof Set && sceneSet.has(normKey));

    const sidecar = ctx?.timingsSidecar;
    let inSidecar = false;
    if (sidecar && typeof sidecar === 'object') {
      if (kind === 'marker') {
        if (Array.isArray(sidecar.markers)) {
          inSidecar = sidecar.markers.some((m) => markerKey(m) === normKey);
        } else if (sidecar.markers && typeof sidecar.markers === 'object') {
          inSidecar = Object.keys(sidecar.markers).some((k) => nfc(k).trim() === normKey);
        }
      } else if (kind === 'beat' && Array.isArray(sidecar.beats)) {
        inSidecar = sidecar.beats.some((b) => beatKey(b) === normKey);
      } else if (kind === 'chapter' && Array.isArray(sidecar.chapters)) {
        inSidecar = sidecar.chapters.some((ch) => chapterKey(ch) === normKey);
      }
    }

    if (inScene && inSidecar) return 'edited';
    if (inScene) return 'scene';
    return 'sidecar';
  }

  _originLabel(origin) {
    if (origin === 'scene') return this._t('tlEditor.originScene');
    if (origin === 'edited') return this._t('tlEditor.originEdited');
    return this._t('tlEditor.originSidecar');
  }

  _selectColor(hex) {
    this._selectedColor = normalizeColor(hex);
    for (const btn of this._swatchButtons) {
      const btnColor = normalizeColor(btn.dataset.color || '');
      const selected = btnColor === this._selectedColor;
      btn.classList.toggle('is-selected', selected);
      btn.setAttribute('aria-pressed', String(selected));
    }
  }

  _readEntities() {
    const ctx = this.getSceneContext();
    const tl = ctx?.timeline ?? null;
    const markers = tl && typeof tl.listMarkers === 'function' ? tl.listMarkers() : [];
    const beats = tl?.beats instanceof Map
      ? Array.from(tl.beats.values()).slice().sort((a, b) => (a.start - b.start) || nfc(a.id).localeCompare(nfc(b.id), 'vi'))
      : [];
    const chapters = Array.isArray(tl?.chapters)
      ? tl.chapters.slice().sort((a, b) => (a.time - b.time) || nfc(a.title).localeCompare(nfc(b.title), 'vi'))
      : [];
    return { markers, beats, chapters };
  }

  refresh() {
    const { markers, beats, chapters } = this._readEntities();
    if (this.toggleBtn) {
      this.toggleBtn.textContent = this._t('tlEditor.toggleBtnCounts', {
        b: beats.length,
        c: chapters.length,
        m: markers.length,
      });
    }
    if (this.isPanelOpen) {
      this._renderPanelList({ markers, beats, chapters });
      this._positionPanel();
    }
    if (this.isPopoverOpen && this._mode && !this._composing && !this._busy) {
      this._syncActiveModeMetadata();
      this._syncPopoverLabels();
      this._validateForm();
    }
  }

  _syncActiveModeMetadata() {
    if (!this._mode || this._mode.isNew) return;
    this._mode.origin = this._getOrigin(this._mode.kind, this._mode.origKey);
    if (this._mode.kind === 'marker') {
      const liveM = this.getSceneContext()?.timeline?.getMarker?.(this._mode.origKey) ?? null;
      if (liveM) {
        this._mode.locked = Boolean(liveM.locked);
      }
    }
  }

  refreshI18n() {
    if (this.dockHeader) {
      this.dockHeader.setAttribute('aria-label', this._t('tlEditor.dockAria'));
    }
    if (this.addBeatBtn) {
      this.addBeatBtn.textContent = this._t('tlEditor.addBeat');
      this.addBeatBtn.title = this._t('tlEditor.addBeatTitle');
      this.addBeatBtn.setAttribute('aria-label', this._t('tlEditor.addBeatTitle'));
    }
    if (this.addChapterBtn) {
      this.addChapterBtn.textContent = this._t('tlEditor.addChapter');
      this.addChapterBtn.title = this._t('tlEditor.addChapterTitle');
      this.addChapterBtn.setAttribute('aria-label', this._t('tlEditor.addChapterTitle'));
    }
    if (this.addMarkerBtn) {
      this.addMarkerBtn.textContent = this._t('tlEditor.addMarker');
      this.addMarkerBtn.title = this._t('tlEditor.addMarkerTitle');
      this.addMarkerBtn.setAttribute('aria-label', this._t('tlEditor.addMarkerTitle'));
    }
    if (this.toggleBtn) {
      this.toggleBtn.title = this._t('tlEditor.toggleTitle');
      this.toggleBtn.setAttribute('aria-label', this._t('tlEditor.toggleTitle'));
    }

    this.panelEl.setAttribute('aria-label', this._t('tlEditor.panelAria'));
    this.panelTitleEl.textContent = this._t('tlEditor.panelTitle');
    this.panelCloseBtn.textContent = this._t('tlEditor.close');
    this.panelCloseBtn.setAttribute('aria-label', this._t('tlEditor.close'));
    this.originHintEl.textContent = this._t('tlEditor.originHint');

    this.popCloseBtn.textContent = this._t('tlEditor.close');
    this.popCloseBtn.setAttribute('aria-label', this._t('tlEditor.close'));
    this.timeSecLabel.querySelector('.fm-tl-field-label').textContent = this._t('tlEditor.fieldTimeSec');
    this.frameLabel.querySelector('.fm-tl-field-label').textContent = this._t('tlEditor.fieldFrame');
    this.startSecLabel.querySelector('.fm-tl-field-label').textContent = this._t('tlEditor.fieldStartSec');
    this.durationSecLabel.querySelector('.fm-tl-field-label').textContent = this._t('tlEditor.fieldDurationSec');
    this.endSecLabel.querySelector('.fm-tl-field-label').textContent = this._t('tlEditor.fieldEndSec');
    this.easeLabelText.textContent = this._t('tlEditor.fieldEase');
    if (this.easeSelect.options[0]) {
      this.easeSelect.options[0].textContent = this._t('tlEditor.easeDefault');
    }
    this.chapterLabelText.textContent = this._t('tlEditor.fieldChapter');
    this.colorLabelText.textContent = this._t('tlEditor.fieldColor');
    for (const btn of this._swatchButtons) {
      const hex = btn.dataset.color || '';
      const label = hex ? this._t('tlEditor.colorSwatchAria', { color: hex }) : this._t('tlEditor.colorNone');
      btn.setAttribute('aria-label', label);
      btn.title = label;
    }
    this.cancelBtn.textContent = this._t('tlEditor.cancel');
    this.deleteBtn.textContent = this._t('tlEditor.delete');
    this.saveBtn.textContent = this._busy ? this._t('tlEditor.saving') : this._t('tlEditor.save');

    this.refresh();
    if (this.isPopoverOpen && this._mode) {
      this._syncPopoverLabels();
      this._validateForm();
    }
  }

  _renderPanelList({ markers, beats, chapters }) {
    this.panelBodyEl.textContent = '';
    const fps = this._getFps();
    const frag = document.createDocumentFragment();

    // Beats section
    const beatSec = this._makeSection(this._t('tlEditor.sectionBeats', { count: beats.length }), 'beats');
    if (beats.length === 0) {
      beatSec.list.appendChild(this._makeEmpty());
    } else {
      for (const b of beats) {
        const id = beatKey(b);
        const start = Number.isFinite(b.start) ? b.start : 0;
        const end = Number.isFinite(b.end) ? b.end : start + DEFAULT_SPAN_SEC;
        const easeTag = typeof b.ease === 'string' && b.ease ? ` · ${b.ease}` : '';
        const meta = `${round3(start)}s–${round3(end)}s${easeTag}`;
        beatSec.list.appendChild(this._makeRow({
          kind: 'beat',
          key: id,
          label: nfc(b.label || id),
          meta,
          jumpTime: start,
          fps,
          origin: this._getOrigin('beat', id),
          record: b,
        }));
      }
    }
    frag.appendChild(beatSec.el);

    // Chapters section
    const chSec = this._makeSection(this._t('tlEditor.sectionChapters', { count: chapters.length }), 'chapters');
    if (chapters.length === 0) {
      chSec.list.appendChild(this._makeEmpty());
    } else {
      for (const ch of chapters) {
        const title = chapterKey(ch);
        const start = Number.isFinite(ch.time) ? ch.time : 0;
        const dur = resolveChapterDuration(ch, chapters);
        const end = round3(start + dur);
        chSec.list.appendChild(this._makeRow({
          kind: 'chapter',
          key: title,
          label: title,
          meta: `${round3(start)}s–${end}s`,
          jumpTime: start,
          fps,
          origin: this._getOrigin('chapter', title),
          record: { ...ch, duration: dur, end },
        }));
      }
    }
    frag.appendChild(chSec.el);

    // Markers section
    const mSec = this._makeSection(this._t('tlEditor.sectionMarkers', { count: markers.length }), 'markers');
    if (markers.length === 0) {
      mSec.list.appendChild(this._makeEmpty());
    } else {
      for (const m of markers) {
        const name = markerKey(m);
        const time = Number.isFinite(m.time) ? m.time : 0;
        const frame = Math.round(time * fps);
        mSec.list.appendChild(this._makeRow({
          kind: 'marker',
          key: name,
          label: name,
          meta: `${round3(time)}s · f${frame}`,
          jumpTime: time,
          fps,
          color: normalizeColor(m.color),
          origin: this._getOrigin('marker', name),
          record: m,
        }));
      }
    }
    frag.appendChild(mSec.el);

    this.panelBodyEl.appendChild(frag);
  }

  _makeSection(titleText, kind) {
    const el = document.createElement('div');
    el.className = 'fm-tl-section';
    el.dataset.tlSection = kind;
    const h = document.createElement('div');
    h.className = 'fm-tl-section-title';
    h.textContent = nfc(titleText);
    const list = document.createElement('div');
    list.className = 'fm-tl-section-list';
    el.appendChild(h);
    el.appendChild(list);
    return { el, list };
  }

  _makeEmpty() {
    const d = document.createElement('div');
    d.className = 'fm-tl-empty';
    d.textContent = this._t('tlEditor.emptySection');
    return d;
  }

  _makeRow({ kind, key, label, meta, jumpTime, fps, color = '', origin, record }) {
    const row = document.createElement('div');
    row.className = 'fm-tl-row';
    row.dataset.tlKind = kind;
    row.dataset.tlKey = key;

    const frame = Math.max(0, Math.round(jumpTime * fps));
    const jumpBtn = document.createElement('button');
    jumpBtn.type = 'button';
    jumpBtn.className = 'fm-tl-row-main';
    jumpBtn.setAttribute('aria-label', this._t('tlEditor.jumpAria', { label, frame }));
    jumpBtn.addEventListener('click', () => {
      this.onSeek(frame);
    });

    if (color) {
      const dot = document.createElement('span');
      dot.className = 'fm-tl-color-dot';
      dot.style.backgroundColor = color;
      dot.setAttribute('aria-hidden', 'true');
      jumpBtn.appendChild(dot);
    }

    const labelSpan = document.createElement('span');
    labelSpan.className = 'fm-tl-row-label';
    labelSpan.textContent = nfc(label);
    const metaSpan = document.createElement('span');
    metaSpan.className = 'fm-tl-row-meta';
    metaSpan.textContent = nfc(meta);

    jumpBtn.appendChild(labelSpan);
    jumpBtn.appendChild(metaSpan);

    const badge = document.createElement('span');
    badge.className = `fm-tl-origin-badge is-${origin}`;
    badge.dataset.origin = origin;
    badge.textContent = this._originLabel(origin);

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'fm-btn fm-btn-xs fm-tl-row-edit';
    editBtn.textContent = this._t('tlEditor.editBtn');
    editBtn.setAttribute('aria-label', this._t('tlEditor.editAria', { label }));
    editBtn.addEventListener('click', () => {
      this.openEdit(kind, record, editBtn);
    });

    row.appendChild(jumpBtn);
    if (kind === 'marker' && record?.locked === true) {
      const lockBadge = document.createElement('span');
      lockBadge.className = 'fm-tl-locked-badge';
      lockBadge.textContent = this._t('tlEditor.lockedBadge');
      row.appendChild(lockBadge);
    }
    row.appendChild(badge);
    row.appendChild(editBtn);
    return row;
  }

  openPanel(opener = null) {
    if (!this.isPanelOpen) {
      this._panelPrevFocus = opener instanceof Element ? opener : document.activeElement;
    }
    this.isPanelOpen = true;
    this.panelEl.hidden = false;
    this.toggleBtn?.setAttribute('aria-expanded', 'true');
    this.toggleBtn?.classList.add('is-active');
    this.refresh();
    this._positionPanel();
    if (this.isPopoverOpen) this._positionPopover();
  }

  closePanel({ restoreFocus = true } = {}) {
    if (!this.isPanelOpen) return;
    this.isPanelOpen = false;
    this.panelEl.hidden = true;
    this.toggleBtn?.setAttribute('aria-expanded', 'false');
    this.toggleBtn?.classList.remove('is-active');
    if (restoreFocus && this._panelPrevFocus?.isConnected && typeof this._panelPrevFocus.focus === 'function') {
      try { this._panelPrevFocus.focus(); } catch { /* ignore */ }
    }
    this._panelPrevFocus = null;
    if (this.isPopoverOpen) this._positionPopover();
  }

  togglePanel(opener = null) {
    if (this.isPanelOpen) this.closePanel();
    else this.openPanel(opener);
  }

  openAdd(kind, opener = null) {
    if (this._busy) return;
    if (kind !== 'marker' && kind !== 'chapter' && kind !== 'beat') return;
    const fps = this._getFps();
    const startSec = this._getPlayheadTimeSec();
    const startFrame = Math.round(startSec * fps);

    this._prevFocus = opener instanceof Element ? opener : document.activeElement;
    this._mode = { kind, isNew: true, origKey: '', origin: 'sidecar', locked: false };
    this._serverError = '';

    this.nameInput.value = '';
    this.noteInput.value = '';
    this.chapterInput.value = '';
    this.timeSecInput.value = String(startSec);
    this.frameInput.value = String(startFrame);
    this.startSecInput.value = String(startSec);
    this.durationSecInput.value = String(DEFAULT_SPAN_SEC);
    this.endSecInput.value = String(round3(startSec + DEFAULT_SPAN_SEC));
    this.easeSelect.value = '';
    this._selectColor(kind === 'marker' ? '#EAB308' : '');

    this._showPopover();
  }

  openEdit(kind, record, opener = null) {
    if (this._busy) return;
    if (!record || (kind !== 'marker' && kind !== 'chapter' && kind !== 'beat')) return;
    const fps = this._getFps();
    const key = kind === 'marker' ? markerKey(record) : (kind === 'beat' ? beatKey(record) : chapterKey(record));
    const origin = this._getOrigin(kind, key);
    const liveMarker = kind === 'marker'
      ? (this.getSceneContext()?.timeline?.getMarker?.(key) ?? null)
      : null;
    const isLocked = kind === 'marker' && Boolean(record.locked ?? liveMarker?.locked);

    this._prevFocus = opener instanceof Element ? opener : document.activeElement;
    this._mode = { kind, isNew: false, origKey: key, origin, locked: isLocked };
    this._serverError = '';

    this.nameInput.value = key;
    if (kind === 'marker') {
      const tSec = Number.isFinite(record.time) ? round3(record.time) : 0;
      this.timeSecInput.value = String(tSec);
      this.frameInput.value = String(Math.round(tSec * fps));
      this.noteInput.value = nfc(record.note ?? '');
      this._selectColor(normalizeColor(record.color));
    } else if (kind === 'chapter') {
      const { chapters } = this._readEntities();
      const sSec = Number.isFinite(record.time) ? round3(record.time) : 0;
      const dur = resolveChapterDuration(record, chapters);
      this.startSecInput.value = String(sSec);
      this.durationSecInput.value = String(dur);
      this.endSecInput.value = String(round3(sSec + dur));
    } else if (kind === 'beat') {
      const sSec = Number.isFinite(record.start) ? round3(record.start) : 0;
      const rawEnd = Number.isFinite(record.end) && record.end > sSec
        ? record.end
        : (sSec + (Number.isFinite(record.duration) && record.duration > 0 ? record.duration : DEFAULT_SPAN_SEC));
      const dur = round3(rawEnd - sSec);
      this.startSecInput.value = String(sSec);
      this.durationSecInput.value = String(dur);
      this.endSecInput.value = String(round3(rawEnd));
      this.noteInput.value = nfc(record.text ?? '');
      this.chapterInput.value = nfc(record.chapter ?? '');
      const easeStr = typeof record.ease === 'string' && REAL_EASING_SET.has(record.ease) ? record.ease : '';
      this.easeSelect.value = easeStr;
    }

    this._showPopover();
  }

  _showPopover() {
    this.isPopoverOpen = true;
    this.backdropEl.hidden = false;
    this.popoverEl.hidden = false;
    this.popoverEl.dataset.tlMode = this._mode?.kind || '';
    this.popoverEl.dataset.tlIsNew = String(Boolean(this._mode?.isNew));
    this._syncPopoverLabels();
    this._validateForm();
    this._positionPopover();
    this.nameInput.focus();
    this.nameInput.select?.();
  }

  _syncPopoverLabels() {
    const mode = this._mode;
    if (!mode) return;
    const isNew = mode.isNew;

    if (mode.kind === 'marker') {
      this.popTitleEl.textContent = this._t(isNew ? 'tlEditor.popoverAddMarker' : 'tlEditor.popoverEditMarker');
      this.nameLabelText.textContent = this._t('tlEditor.fieldName');
      this.nameInput.placeholder = this._t('tlEditor.placeholderMarker');
      this.noteLabelText.textContent = this._t('tlEditor.fieldNote');
      this.noteInput.placeholder = this._t('tlEditor.placeholderNote');
      this.markerTimeRow.hidden = false;
      this.spanRow.hidden = true;
      this.easeField.hidden = true;
      this.chapterField.hidden = true;
      this.colorField.hidden = false;
      this.noteField.hidden = false;
    } else if (mode.kind === 'chapter') {
      this.popTitleEl.textContent = this._t(isNew ? 'tlEditor.popoverAddChapter' : 'tlEditor.popoverEditChapter');
      this.nameLabelText.textContent = this._t('tlEditor.fieldTitle');
      this.nameInput.placeholder = this._t('tlEditor.placeholderChapter');
      this.markerTimeRow.hidden = true;
      this.spanRow.hidden = false;
      this.easeField.hidden = true;
      this.chapterField.hidden = true;
      this.colorField.hidden = true;
      this.noteField.hidden = true;
    } else {
      this.popTitleEl.textContent = this._t(isNew ? 'tlEditor.popoverAddBeat' : 'tlEditor.popoverEditBeat');
      this.nameLabelText.textContent = this._t('tlEditor.fieldBeatName');
      this.nameInput.placeholder = this._t('tlEditor.placeholderBeat');
      this.noteLabelText.textContent = this._t('tlEditor.fieldBeatText');
      this.noteInput.placeholder = this._t('tlEditor.placeholderNote');
      this.markerTimeRow.hidden = true;
      this.spanRow.hidden = false;
      this.easeField.hidden = false;
      this.chapterField.hidden = false;
      this.colorField.hidden = true;
      this.noteField.hidden = false;
    }

    this.popOriginBadge.textContent = this._originLabel(mode.origin);
    this.popOriginBadge.className = `fm-tl-origin-badge is-${mode.origin}`;
    this.popOriginBadge.dataset.origin = mode.origin;
    const isLockedMarker = mode.kind === 'marker' && Boolean(mode.locked);
    if (this.popLockedBadge) {
      this.popLockedBadge.textContent = this._t('tlEditor.lockedBadge');
      this.popLockedBadge.hidden = !isLockedMarker;
    }
    this.deleteBtn.hidden = isNew;
    this.deleteBtn.disabled = this._busy || isLockedMarker;
    if (isLockedMarker) {
      this.deleteBtn.title = this._t('tlEditor.lockedDeleteTitle');
      this.deleteBtn.setAttribute('aria-label', this._t('tlEditor.lockedDeleteTitle'));
    } else {
      this.deleteBtn.removeAttribute('title');
      this.deleteBtn.removeAttribute('aria-label');
    }
    this.cancelBtn.disabled = this._busy;
    this.popCloseBtn.disabled = this._busy;
  }

  closePopover({ restoreFocus = true, force = false } = {}) {
    if (!this.isPopoverOpen) return;
    if (this._busy && !force) return;
    this.isPopoverOpen = false;
    this.backdropEl.hidden = true;
    this.popoverEl.hidden = true;
    this._mode = null;
    this._serverError = '';
    this._composing = false;
    this.errorEl.hidden = true;
    this.errorEl.textContent = '';

    const prev = this._prevFocus;
    this._prevFocus = null;
    if (restoreFocus) {
      const target = prev && prev.isConnected && typeof prev.focus === 'function'
        ? prev
        : (this.isPanelOpen && this.panelCloseBtn?.isConnected
            ? this.panelCloseBtn
            : (this.toggleBtn?.isConnected ? this.toggleBtn : null));
      if (target) {
        try {
          target.focus();
        } catch {
          // ignore unfocusable element
        }
      }
    }
  }

  _getPanelAnchorTop() {
    const bar = this.hostBarEl || document.getElementById('timeline-bar');
    const barRect = bar?.getBoundingClientRect?.();
    const transport = document.getElementById('stage-transport-bar');
    const transportRect = transport?.getBoundingClientRect?.();
    if (
      transportRect
      && transportRect.height > 0
      && (!barRect || transportRect.top < barRect.top)
    ) {
      return transportRect.top;
    }
    return barRect?.top;
  }

  _getTopbarBottom() {
    const header = document.querySelector('header.fm-toolbar, header[role="banner"]');
    const r = header?.getBoundingClientRect?.();
    if (r && Number.isFinite(r.bottom) && r.height > 0) {
      return Math.max(52, Math.ceil(r.bottom) + 4);
    }
    return 52;
  }

  _positionPanel() {
    const anchorTop = this._getPanelAnchorTop();
    const topClear = this._getTopbarBottom();
    const bottomPx = Number.isFinite(anchorTop)
      ? Math.max(8, Math.round(window.innerHeight - anchorTop + 6))
      : 160;
    const minAvailH = 72;
    const clampedBottom = Math.min(bottomPx, Math.max(8, window.innerHeight - topClear - minAvailH));
    this.panelEl.style.bottom = `${clampedBottom}px`;
    this.panelEl.style.left = window.innerWidth > 900 ? '68px' : '6px';
    const maxH = Math.max(minAvailH, window.innerHeight - clampedBottom - topClear);
    const heightCap = window.innerHeight <= 680 ? 200 : 360;
    this.panelEl.style.maxHeight = `${Math.min(heightCap, maxH)}px`;
  }

  _positionPopover() {
    const anchorTop = this._getPanelAnchorTop();
    const bottomPx = Number.isFinite(anchorTop)
      ? Math.max(8, Math.round(window.innerHeight - anchorTop + 8))
      : 168;
    const clampedBottom = Math.min(bottomPx, Math.max(8, window.innerHeight - 280));
    this.popoverEl.style.bottom = `${clampedBottom}px`;
    this.popoverEl.style.maxHeight = `${Math.max(180, window.innerHeight - clampedBottom - 16)}px`;
    if (window.innerWidth <= 900) {
      this.popoverEl.style.left = '50%';
      this.popoverEl.style.transform = 'translateX(-50%)';
    } else if (this.isPanelOpen) {
      const panelRect = this.panelEl.getBoundingClientRect();
      const popWidth = Math.min(390, window.innerWidth - 16);
      const desiredLeft = Math.round(panelRect.right + 10);
      const maxLeft = Math.max(12, window.innerWidth - popWidth - 12);
      this.popoverEl.style.left = `${Math.min(desiredLeft, maxLeft)}px`;
      this.popoverEl.style.transform = 'none';
    } else {
      this.popoverEl.style.left = '68px';
      this.popoverEl.style.transform = 'none';
    }
  }

  _validateForm() {
    const mode = this._mode;
    if (!mode) return { ok: false, error: '' };

    const name = nfc(this.nameInput.value).trim();
    if (!name) {
      return this._setValidationError(this._t('tlEditor.errNameRequired'));
    }
    if (name.length > MAX_LABEL_LEN) {
      return this._setValidationError(this._t('tlEditor.errNameTooLong', { max: MAX_LABEL_LEN }));
    }

    const { markers, beats, chapters } = this._readEntities();
    if (mode.kind === 'marker') {
      const conflict = markers.some((m) => {
        const k = markerKey(m);
        return k === name && (mode.isNew || k !== mode.origKey);
      });
      if (conflict) {
        return this._setValidationError(this._t('tlEditor.errDuplicate', { name }));
      }
      const timeSec = parseFiniteNumber(this.timeSecInput.value);
      if (!Number.isFinite(timeSec) || timeSec < 0) {
        return this._setValidationError(this._t('tlEditor.errInvalidTime'));
      }
      const frame = parseFiniteNumber(this.frameInput.value);
      if (!Number.isFinite(frame) || frame < 0 || !Number.isInteger(frame)) {
        return this._setValidationError(this._t('tlEditor.errInvalidFrame'));
      }
      const note = nfc(this.noteInput.value);
      if (note.length > MAX_NOTE_LEN) {
        return this._setValidationError(this._t('tlEditor.errNoteTooLong', { max: MAX_NOTE_LEN }));
      }
      this._clearValidationError();
      return {
        ok: true,
        values: {
          name,
          time: round3(timeSec),
          color: this._selectedColor,
          note: note.trim(),
        },
      };
    }

    if (mode.kind === 'chapter') {
      const conflict = chapters.some((ch) => {
        const k = chapterKey(ch);
        return k === name && (mode.isNew || k !== mode.origKey);
      });
      if (conflict) {
        return this._setValidationError(this._t('tlEditor.errDuplicate', { name }));
      }
      const startSec = parseFiniteNumber(this.startSecInput.value);
      const durationSec = parseFiniteNumber(this.durationSecInput.value);
      const endSec = parseFiniteNumber(this.endSecInput.value);
      if (!Number.isFinite(startSec) || startSec < 0) {
        return this._setValidationError(this._t('tlEditor.errInvalidStart'));
      }
      if (!Number.isFinite(durationSec)) {
        return this._setValidationError(this._t('tlEditor.errInvalidDuration'));
      }
      if (!Number.isFinite(endSec)) {
        return this._setValidationError(this._t('tlEditor.errEndBeforeStart'));
      }
      if (durationSec >= 0 && durationSec < 0.001) {
        return this._setValidationError(this._t('tlEditor.errInvalidDuration'));
      }
      if (durationSec < 0 && endSec >= startSec) {
        return this._setValidationError(this._t('tlEditor.errInvalidDuration'));
      }
      const roundedStart = round3(startSec);
      const roundedEnd = round3(endSec);
      const roundedDur = round3(roundedEnd - roundedStart);
      if (roundedEnd <= roundedStart) {
        return this._setValidationError(this._t('tlEditor.errEndBeforeStart'));
      }
      if (roundedDur < 0.001) {
        return this._setValidationError(this._t('tlEditor.errInvalidDuration'));
      }
      this._clearValidationError();
      return {
        ok: true,
        values: {
          title: name,
          time: roundedStart,
          duration: roundedDur,
          end: roundedEnd,
        },
      };
    }

    // Beat
    const conflict = beats.some((b) => {
      const k = beatKey(b);
      return k === name && (mode.isNew || k !== mode.origKey);
    });
    if (conflict) {
      return this._setValidationError(this._t('tlEditor.errDuplicate', { name }));
    }
    const startSec = parseFiniteNumber(this.startSecInput.value);
    const durationSec = parseFiniteNumber(this.durationSecInput.value);
    const endSec = parseFiniteNumber(this.endSecInput.value);
    if (!Number.isFinite(startSec) || startSec < 0) {
      return this._setValidationError(this._t('tlEditor.errInvalidStart'));
    }
    if (!Number.isFinite(durationSec)) {
      return this._setValidationError(this._t('tlEditor.errInvalidDuration'));
    }
    if (!Number.isFinite(endSec)) {
      return this._setValidationError(this._t('tlEditor.errEndBeforeStart'));
    }
    if (durationSec >= 0 && durationSec < 0.001) {
      return this._setValidationError(this._t('tlEditor.errInvalidDuration'));
    }
    if (durationSec < 0 && endSec >= startSec) {
      return this._setValidationError(this._t('tlEditor.errInvalidDuration'));
    }
    const roundedStart = round3(startSec);
    const roundedEnd = round3(endSec);
    const roundedDur = round3(roundedEnd - roundedStart);
    if (roundedEnd <= roundedStart) {
      return this._setValidationError(this._t('tlEditor.errEndBeforeStart'));
    }
    if (roundedDur < 0.001) {
      return this._setValidationError(this._t('tlEditor.errInvalidDuration'));
    }
    const ease = nfc(this.easeSelect.value).trim();
    if (ease && !REAL_EASING_SET.has(ease)) {
      return this._setValidationError(this._t('tlEditor.errInvalidEase'));
    }
    const text = nfc(this.noteInput.value);
    if (text.length > MAX_NOTE_LEN) {
      return this._setValidationError(this._t('tlEditor.errNoteTooLong', { max: MAX_NOTE_LEN }));
    }
    const chapter = nfc(this.chapterInput.value).trim();
    if (chapter.length > MAX_LABEL_LEN) {
      return this._setValidationError(this._t('tlEditor.errNameTooLong', { max: MAX_LABEL_LEN }));
    }
    this._clearValidationError();
    return {
      ok: true,
      values: {
        id: name,
        label: name,
        start: roundedStart,
        duration: roundedDur,
        end: roundedEnd,
        text: text.trim(),
        chapter: chapter || null,
        ease: ease || null,
      },
    };
  }

  _setValidationError(msg) {
    this.errorEl.textContent = nfc(msg);
    this.errorEl.hidden = false;
    this.saveBtn.disabled = true;
    return { ok: false, error: msg };
  }

  _clearValidationError() {
    if (this._serverError) {
      this.errorEl.textContent = nfc(this._serverError);
      this.errorEl.hidden = false;
    } else {
      this.errorEl.textContent = '';
      this.errorEl.hidden = true;
    }
    this.saveBtn.disabled = this._busy;
  }

  _buildNextSidecarForSave(mode, values) {
    const ctx = this.getSceneContext();
    const fps = this._getFps();
    const sidecar = normalizeSidecarShape(ctx?.timingsSidecar, fps);

    if (mode.kind === 'marker') {
      const baseSet = ctx?.baseMarkerNames instanceof Set ? ctx.baseMarkerNames : new Set();
      const origKey = mode.isNew ? values.name : mode.origKey;
      const prevEntry = sidecar.markers.find((m) => markerKey(m) === origKey) ?? {};
      const liveMarker = !mode.isNew && typeof ctx?.timeline?.getMarker === 'function'
        ? ctx.timeline.getMarker(origKey)
        : null;
      const nextEntry = {
        ...prevEntry,
        name: values.name,
        time: values.time,
      };
      delete nextEntry.previousName;
      delete nextEntry.timeSec;
      delete nextEntry.frame;
      delete nextEntry.label;
      if (prevEntry.locked === true || liveMarker?.locked === true) {
        nextEntry.locked = true;
      } else if (prevEntry.locked === false) {
        nextEntry.locked = false;
      }
      if (values.color) nextEntry.color = values.color;
      else delete nextEntry.color;
      if (values.note) nextEntry.note = values.note;
      else delete nextEntry.note;

      sidecar.markers = sidecar.markers.filter((m) => {
        const k = markerKey(m);
        return k !== origKey && k !== values.name;
      });
      sidecar.markers.push(nextEntry);
      sidecar.deletedMarkers = removeId(sidecar.deletedMarkers, values.name);
      if (!mode.isNew && mode.origKey !== values.name && baseSet.has(mode.origKey)) {
        sidecar.deletedMarkers = addUniqueId(sidecar.deletedMarkers, mode.origKey);
      }
      return finalizeSidecar(sidecar);
    }

    if (mode.kind === 'chapter') {
      const baseSet = ctx?.baseChapterTitles instanceof Set ? ctx.baseChapterTitles : new Set();
      const origKey = mode.isNew ? values.title : mode.origKey;
      const prevEntry = sidecar.chapters.find((c) => chapterKey(c) === origKey) ?? {};
      const nextEntry = {
        ...prevEntry,
        title: values.title,
        time: values.time,
        duration: values.duration,
        end: values.end,
      };
      delete nextEntry.previousTitle;
      delete nextEntry.startSec;
      delete nextEntry.startFrame;
      delete nextEntry.endSec;
      delete nextEntry.durationSec;
      delete nextEntry.label;

      sidecar.chapters = sidecar.chapters.filter((c) => {
        const k = chapterKey(c);
        return k !== origKey && k !== values.title;
      });
      sidecar.chapters.push(nextEntry);
      sidecar.chapters.sort((a, b) => (a.time - b.time) || chapterKey(a).localeCompare(chapterKey(b), 'vi'));
      sidecar.deletedChapters = removeId(sidecar.deletedChapters, values.title);
      if (!mode.isNew && mode.origKey !== values.title && baseSet.has(mode.origKey)) {
        sidecar.deletedChapters = addUniqueId(sidecar.deletedChapters, mode.origKey);
      }
      return finalizeSidecar(sidecar);
    }

    // Beat
    const baseSet = ctx?.baseBeatIds instanceof Set ? ctx.baseBeatIds : new Set();
    const origKey = mode.isNew ? values.id : mode.origKey;
    const prevEntry = sidecar.beats.find((b) => beatKey(b) === origKey) ?? {};
    const liveBeat = !mode.isNew && ctx?.timeline?.beats instanceof Map
      ? ctx.timeline.beats.get(origKey)
      : null;
    const existingLabel = typeof prevEntry.label === 'string' && prevEntry.label.trim()
      ? nfc(prevEntry.label).trim()
      : (typeof liveBeat?.label === 'string' && liveBeat.label.trim() ? nfc(liveBeat.label).trim() : '');
    const preservedLabel = !mode.isNew && existingLabel && existingLabel !== origKey
      ? existingLabel
      : values.label;
    const nextEntry = {
      ...prevEntry,
      id: values.id,
      label: preservedLabel,
      start: values.start,
      duration: values.duration,
      end: values.end,
      text: values.text,
      chapter: values.chapter,
    };
    delete nextEntry.previousId;
    delete nextEntry.startSec;
    delete nextEntry.startFrame;
    delete nextEntry.endSec;
    delete nextEntry.durationSec;
    delete nextEntry.name;
    if (values.ease) nextEntry.ease = values.ease;
    else delete nextEntry.ease;

    sidecar.beats = sidecar.beats.filter((b) => {
      const k = beatKey(b);
      return k !== origKey && k !== values.id;
    });
    sidecar.beats.push(nextEntry);
    sidecar.beats.sort((a, b) => (a.start - b.start) || beatKey(a).localeCompare(beatKey(b), 'vi'));
    sidecar.deletedBeats = removeId(sidecar.deletedBeats, values.id);
    if (!mode.isNew && mode.origKey !== values.id && baseSet.has(mode.origKey)) {
      sidecar.deletedBeats = addUniqueId(sidecar.deletedBeats, mode.origKey);
    }
    return finalizeSidecar(sidecar);
  }

  _buildNextSidecarForDelete(mode) {
    const ctx = this.getSceneContext();
    const fps = this._getFps();
    const sidecar = normalizeSidecarShape(ctx?.timingsSidecar, fps);

    if (mode.kind === 'marker') {
      const baseSet = ctx?.baseMarkerNames instanceof Set ? ctx.baseMarkerNames : new Set();
      sidecar.markers = sidecar.markers.filter((m) => markerKey(m) !== mode.origKey);
      if (baseSet.has(mode.origKey)) {
        sidecar.deletedMarkers = addUniqueId(sidecar.deletedMarkers, mode.origKey);
      }
      return finalizeSidecar(sidecar);
    }

    if (mode.kind === 'chapter') {
      const baseSet = ctx?.baseChapterTitles instanceof Set ? ctx.baseChapterTitles : new Set();
      sidecar.chapters = sidecar.chapters.filter((c) => chapterKey(c) !== mode.origKey);
      if (baseSet.has(mode.origKey)) {
        sidecar.deletedChapters = addUniqueId(sidecar.deletedChapters, mode.origKey);
      }
      return finalizeSidecar(sidecar);
    }

    const baseSet = ctx?.baseBeatIds instanceof Set ? ctx.baseBeatIds : new Set();
    sidecar.beats = sidecar.beats.filter((b) => beatKey(b) !== mode.origKey);
    if (baseSet.has(mode.origKey)) {
      sidecar.deletedBeats = addUniqueId(sidecar.deletedBeats, mode.origKey);
    }
    return finalizeSidecar(sidecar);
  }

  async _handleSave() {
    if (this._busy || !this._mode) return;
    if (!this.getSceneContext()?.timeline) {
      this._serverError = this._t('tlEditor.errNoTimeline');
      this._clearValidationError();
      return;
    }
    this._serverError = '';
    const check = this._validateForm();
    if (!check.ok) return;

    const mode = this._mode;
    const nextSidecar = this._buildNextSidecarForSave(mode, check.values);
    const label = mode.kind === 'marker'
      ? check.values.name
      : (mode.kind === 'chapter' ? check.values.title : check.values.id);

    this._setBusy(true);
    try {
      const kindLabel = mode.kind === 'marker'
        ? this._t('tlEditor.kindMarker')
        : (mode.kind === 'chapter' ? this._t('tlEditor.kindChapter') : this._t('tlEditor.kindBeat'));
      const commitResult = await this.onCommitTimings(nextSidecar, {
        label: this._t(mode.isNew ? 'tlEditor.historyAdd' : 'tlEditor.historyEdit', { kind: kindLabel, label }),
      });
      if (commitResult?.stale || this._mode !== mode) {
        return;
      }
      const prevFocus = this._prevFocus;
      this.closePopover({ restoreFocus: false, force: true });
      this.refresh();
      const savedEditBtn = this.isPanelOpen
        ? Array.from(this.panelBodyEl.querySelectorAll('.fm-tl-row'))
            .find((el) => el.dataset.tlKind === mode.kind && el.dataset.tlKey === label)
            ?.querySelector('.fm-tl-row-edit')
        : null;
      const focusTarget = savedEditBtn?.isConnected
        ? savedEditBtn
        : (prevFocus?.isConnected ? prevFocus : (this.isPanelOpen ? this.panelCloseBtn : this.toggleBtn));
      if (focusTarget?.isConnected && typeof focusTarget.focus === 'function') {
        try { focusTarget.focus(); } catch { /* ignore */ }
      }
      if (mode.kind === 'marker') {
        this.onStatus(this._t('tlEditor.savedMarker', { label, time: check.values.time }), false);
      } else if (mode.kind === 'chapter') {
        this.onStatus(this._t('tlEditor.savedChapter', { label, start: check.values.time, end: check.values.end }), false);
      } else {
        this.onStatus(this._t('tlEditor.savedBeat', { label, start: check.values.start, end: check.values.end }), false);
      }
    } catch (err) {
      const msg = nfc(err?.message || 'error');
      const errText = this._t('tlEditor.errSaveFailed', { error: msg });
      if (this._mode === mode) {
        this._serverError = errText;
        this.errorEl.textContent = errText;
        this.errorEl.hidden = false;
      }
      this.onStatus(errText, true);
    } finally {
      this._setBusy(false);
      if (this.isPopoverOpen && this._mode) {
        this._validateForm();
      }
    }
  }

  async _handleDelete() {
    if (this._busy || !this._mode || this._mode.isNew || (this._mode.kind === 'marker' && this._mode.locked)) return;
    const mode = this._mode;
    const nextSidecar = this._buildNextSidecarForDelete(mode);
    const label = mode.origKey;

    this._setBusy(true);
    try {
      const kindLabel = mode.kind === 'marker'
        ? this._t('tlEditor.kindMarker')
        : (mode.kind === 'chapter' ? this._t('tlEditor.kindChapter') : this._t('tlEditor.kindBeat'));
      const commitResult = await this.onCommitTimings(nextSidecar, {
        label: this._t('tlEditor.historyDelete', { kind: kindLabel, label }),
      });
      if (commitResult?.stale || this._mode !== mode) {
        return;
      }
      this.closePopover({ force: true });
      this.refresh();
      if (mode.kind === 'marker') {
        this.onStatus(this._t('tlEditor.deletedMarker', { label }), false);
      } else if (mode.kind === 'chapter') {
        this.onStatus(this._t('tlEditor.deletedChapter', { label }), false);
      } else {
        this.onStatus(this._t('tlEditor.deletedBeat', { label }), false);
      }
    } catch (err) {
      const msg = nfc(err?.message || 'error');
      const errText = this._t('tlEditor.errDeleteFailed', { error: msg });
      if (this._mode === mode) {
        this._serverError = errText;
        this.errorEl.textContent = errText;
        this.errorEl.hidden = false;
      }
      this.onStatus(errText, true);
    } finally {
      this._setBusy(false);
      if (this.isPopoverOpen && this._mode) {
        this._validateForm();
      }
    }
  }

  _setBusy(busy) {
    this._busy = Boolean(busy);
    const isLockedMarker = this._mode?.kind === 'marker' && Boolean(this._mode?.locked);
    this.saveBtn.disabled = this._busy;
    this.saveBtn.textContent = this._busy ? this._t('tlEditor.saving') : this._t('tlEditor.save');
    this.deleteBtn.disabled = this._busy || isLockedMarker;
    this.cancelBtn.disabled = this._busy;
    this.popCloseBtn.disabled = this._busy;
  }

  handleKeyDown(ev) {
    if (this._composing || isImeEvent(ev)) {
      return true;
    }
    if (!this.isPopoverOpen) {
      if (this.isPanelOpen && ev.key === 'Escape') {
        ev.preventDefault();
        this.closePanel();
        return true;
      }
      return false;
    }
    if (ev.key === 'Escape') {
      ev.preventDefault();
      this.closePopover();
      return true;
    }
    if (ev.key === 'Tab') {
      const focusables = getFocusableElements(this.popoverEl);
      if (focusables.length === 0) {
        ev.preventDefault();
        return true;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (ev.shiftKey) {
        if (active === first || !this.popoverEl.contains(active)) {
          ev.preventDefault();
          last.focus();
        }
      } else if (active === last || !this.popoverEl.contains(active)) {
        ev.preventDefault();
        first.focus();
      }
      return true;
    }
    if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && String(ev.key || '').toLowerCase() === 'k') {
      ev.preventDefault();
      return true;
    }
    // Block all other Studio shortcuts while popover is open
    return true;
  }

  dispose() {
    this.closePopover({ restoreFocus: false, force: true });
    this.closePanel({ restoreFocus: false });
    this._ac.abort();
    this.panelEl?.remove();
    this.popoverEl?.remove();
    this.backdropEl?.remove();
    this.panelRegistry?.unregister?.('timeline-editor-panel');
  }
}

export default {
  OBSIDIAN_MARKER_COLORS,
  TimelineEditorController,
};

/**
 * Fremion Studio — Wave 12 System 5: Render Manager UI (`W12-M8`, `ADR-062`)
 *
 * Pure browser-safe ESM, safe DOM creation (zero unsafe HTML sinks, zero inline
 * style strings, zero external URLs, zero window.confirm/alert/prompt, zero
 * Math.random/Date.now/performance.now), Obsidian Editorial styling in `w12.css`,
 * and 1:1 VI/EN NFC localization.
 */

import { t, normalizeNfc } from '/i18n.js';

const TABS = Object.freeze(['new', 'queue', 'history', 'compare']);
const FORMAT_OPTIONS = Object.freeze(['mp4', 'png-sequence', 'png-thumbnail', 'wav', 'bundle']);
const SCOPE_OPTIONS = Object.freeze(['scene', 'range', 'section', 'frame', 'sequence']);

function nfc(v) {
  return normalizeNfc(v);
}

function el(tag, className = '', attrs = {}) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (v === true) node.setAttribute(k, '');
    else if (k === 'text') node.textContent = nfc(v);
    else node.setAttribute(k, String(v));
  }
  return node;
}

function clearEl(node) {
  if (!node) return;
  while (node.firstChild) node.removeChild(node.firstChild);
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function sanitizeTokenPreview(raw, fallback = 'item') {
  const cleaned = nfc(raw)
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/\.+$/g, '')
    .replace(/_+/g, '_')
    .slice(0, 80);
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback;
  if (/^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9]|CONIN\$|CONOUT\$|CLOCK\$)(?:\.|$)/i.test(cleaned)) {
    return `${fallback}_${cleaned}`;
  }
  return cleaned;
}

function trapModalTab(dialogEl, ev) {
  if (!dialogEl || ev.key !== 'Tab') return;
  const focusables = Array.from(
    dialogEl.querySelectorAll('button, input, select, textarea, a[href], video[controls], audio[controls], [tabindex]:not([tabindex="-1"])'),
  ).filter((node) => !node.disabled && !node.hidden && node.offsetParent !== null);
  if (focusables.length === 0) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (ev.shiftKey) {
    if (document.activeElement === first || !dialogEl.contains(document.activeElement)) {
      ev.preventDefault();
      last.focus();
    }
  } else if (document.activeElement === last || !dialogEl.contains(document.activeElement)) {
    ev.preventDefault();
    first.focus();
  }
}

function statusLabel(status) {
  return t(`w12.render.status.${status}`);
}

function stageLabel(stage) {
  return t(`w12.render.stage.${stage}`);
}

function formatLabel(fmt) {
  return t(`w12.render.format.${fmt}`);
}

function scopeLabel(scope) {
  return t(`w12.render.scope.${scope}`);
}

function presetLabel(preset) {
  if (!preset) return '';
  if (preset.builtIn && preset.labelKey) return t(preset.labelKey);
  return nfc(preset.label || preset.id);
}

export class RenderQueuePanelController {
  constructor({
    buildHeaders = () => ({}),
    getSceneMeta = () => ({}),
    onStatus = () => {},
    onClose = null,
  } = {}) {
    this._buildHeaders = buildHeaders;
    this._getSceneMeta = getSceneMeta;
    this._onStatus = onStatus;
    this._onClose = typeof onClose === 'function' ? onClose : null;

    this.isModalOpen = false;
    this.isWorkspaceActive = false;
    this._workspaceHostEl = null;
    this._activeTab = 'new';
    this._queue = null;
    this._sceneMeta = null;
    this._loadSeq = 0;
    this._compareSeq = 0;
    this._mutating = false;
    this._restoreFocusEl = null;
    this._inlineConfirm = null; // { kind, id, label }
    this._confirmRestoreSelector = null;
    this._previewJobId = null;
    this._compareJobIdA = '';
    this._compareJobIdB = '';
    this._compareData = null;
    this._compareLoading = false;
    this._compareError = null;
    this._compareMode = 'wipe'; // 'wipe' | 'side'
    this._wipePct = 50;
    this._selectedBatchPresets = new Set();

    this._draft = {
      presetId: 'mp4-1080p60',
      format: 'mp4',
      scope: 'scene',
      width: 1920,
      height: 1080,
      fps: 60,
      crf: 18,
      includeAudio: true,
      mastering: true,
      startFrame: 0,
      endFrame: null,
      frame: 0,
      section: '',
      namingTemplate: '{scene}_{preset}_{seq}',
      outputSubdir: 'renders',
      newPresetId: '',
      newPresetLabel: '',
    };

    this._backdrop = null;
    this._dialog = null;
    this._bodyEl = null;
    this._tabsBar = null;
    this._titleEl = null;
    this._closeBtn = null;
    this._summaryEl = null;
    this._keyHandler = (ev) => this._onKeyDown(ev);
    this._buildModal();
  }

  get isOpen() {
    return this.isModalOpen || this.isWorkspaceActive;
  }

  getRestoreFocusTarget() {
    return this._restoreFocusEl;
  }

  setRestoreFocusTarget(el) {
    this._restoreFocusEl = el || null;
  }

  _headers(json = false) {
    const base = typeof this._buildHeaders === 'function' ? (this._buildHeaders() || {}) : {};
    if (!json) return { ...base };
    return { ...base, 'Content-Type': 'application/json' };
  }

  _buildModal() {
    const backdrop = el('div', 'fm-w12-modal-backdrop fm-w12-rq-backdrop', {
      id: 'w12-render-queue-backdrop',
      hidden: true,
    });
    backdrop.addEventListener('click', (ev) => {
      if (ev.target === backdrop) this.close();
    });

    const dialog = el('div', 'fm-w12-modal fm-w12-modal-wide fm-w12-rq-modal', {
      id: 'w12-render-queue-modal',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'w12-rq-title',
    });

    const head = el('div', 'fm-w12-modal-head fm-w12-rq-head');
    const titleWrap = el('div', 'fm-w12-rq-title-wrap');
    const title = el('h2', 'fm-w12-modal-title fm-w12-rq-title', {
      id: 'w12-rq-title',
      text: t('w12.render.title'),
    });
    const summary = el('span', 'fm-w12-rq-summary', { id: 'w12-rq-summary' });
    titleWrap.appendChild(title);
    titleWrap.appendChild(summary);

    const closeBtn = el('button', 'fm-w12-btn fm-w12-rq-close', {
      id: 'w12-rq-close-btn',
      type: 'button',
      'aria-label': t('w12.render.close'),
      text: '×',
    });
    closeBtn.addEventListener('click', () => {
      if (this.isWorkspaceActive) this.deactivateWorkspace({ restoreFocus: false, notifyClose: true });
      else this.close();
    });
    head.appendChild(titleWrap);
    head.appendChild(closeBtn);

    const tabsBar = el('div', 'fm-w12-rq-tabs', {
      role: 'tablist',
      'aria-label': t('w12.render.tabsAria'),
    });
    for (const tabId of TABS) {
      const btn = el('button', 'fm-w12-rq-tab', {
        id: `w12-rq-tab-${tabId}`,
        type: 'button',
        role: 'tab',
        'data-rq-tab': tabId,
        'aria-selected': String(tabId === this._activeTab),
        tabindex: tabId === this._activeTab ? '0' : '-1',
        text: t(`w12.render.tab.${tabId}`),
      });
      btn.addEventListener('click', () => this.setTab(tabId));
      tabsBar.appendChild(btn);
    }
    tabsBar.addEventListener('keydown', (ev) => {
      if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight' && ev.key !== 'Home' && ev.key !== 'End') return;
      ev.preventDefault();
      const idx = TABS.indexOf(this._activeTab);
      let next = idx;
      if (ev.key === 'ArrowRight') next = (idx + 1) % TABS.length;
      else if (ev.key === 'ArrowLeft') next = (idx - 1 + TABS.length) % TABS.length;
      else if (ev.key === 'Home') next = 0;
      else if (ev.key === 'End') next = TABS.length - 1;
      this.setTab(TABS[next]);
      tabsBar.querySelector(`[data-rq-tab="${TABS[next]}"]`)?.focus();
    });

    const body = el('div', 'fm-w12-rq-body', {
      id: 'w12-rq-body',
      role: 'tabpanel',
    });

    dialog.appendChild(head);
    dialog.appendChild(tabsBar);
    dialog.appendChild(body);
    backdrop.appendChild(dialog);
    document.body.appendChild(backdrop);

    this._backdrop = backdrop;
    this._dialog = dialog;
    this._bodyEl = body;
    this._tabsBar = tabsBar;
    this._titleEl = title;
    this._closeBtn = closeBtn;
    this._summaryEl = summary;
  }

  _restoreAfterConfirm() {
    const sel = this._confirmRestoreSelector;
    this._confirmRestoreSelector = null;
    const target = (sel && this._bodyEl?.querySelector(sel)) || this._closeBtn;
    if (target && typeof target.focus === 'function' && target.isConnected) target.focus();
  }

  _onKeyDown(ev) {
    if (!this.isOpen) return;
    if (ev.isComposing || ev.keyCode === 229) return;
    if (ev.key === 'Escape') {
      if (this._inlineConfirm) {
        ev.preventDefault();
        ev.stopPropagation();
        this._inlineConfirm = null;
        this._renderBody();
        this._restoreAfterConfirm();
        return;
      }
      if (this.isModalOpen) {
        ev.preventDefault();
        ev.stopPropagation();
        this.close();
      }
      return;
    }
    if (this.isModalOpen) {
      trapModalTab(this._dialog, ev);
    }
  }

  _syncCloseButtonPresentation() {
    if (!this._closeBtn) return;
    if (this.isWorkspaceActive) {
      const label = t('w12.render.backToStage');
      this._closeBtn.textContent = `← ${label}`;
      this._closeBtn.setAttribute('aria-label', label);
      this._closeBtn.title = label;
    } else {
      const label = t('w12.render.close');
      this._closeBtn.textContent = '×';
      this._closeBtn.setAttribute('aria-label', label);
      this._closeBtn.title = label;
    }
  }

  _clampDraftEndFrame() {
    const meta = this._getSceneMeta() || {};
    if (Number.isInteger(meta.durationInFrames) && meta.durationInFrames > 0) {
      const maxF = meta.durationInFrames - 1;
      if (this._draft.endFrame === null || this._draft.endFrame === undefined) {
        this._draft.endFrame = maxF;
      } else {
        this._draft.endFrame = Math.min(Math.max(0, this._draft.endFrame), maxF);
      }
    }
  }

  async activateWorkspace(hostEl, { tab = null, restoreFocusEl = null } = {}) {
    if (!hostEl || !this._dialog) return;
    if (this.isModalOpen) {
      this.isModalOpen = false;
      this._backdrop.hidden = true;
      window.removeEventListener('keydown', this._keyHandler, true);
    }
    if (tab && TABS.includes(tab)) this._activeTab = tab;
    this._restoreFocusEl = restoreFocusEl || this._restoreFocusEl || null;
    this._workspaceHostEl = hostEl;
    this.isWorkspaceActive = true;
    this._inlineConfirm = null;

    this._backdrop.hidden = true;
    if (this._dialog.parentNode !== hostEl) {
      hostEl.appendChild(this._dialog);
    }
    this._dialog.classList.add('is-workspace');
    this._dialog.setAttribute('role', 'region');
    this._dialog.setAttribute('aria-modal', 'false');
    this._syncCloseButtonPresentation();
    window.addEventListener('keydown', this._keyHandler, true);
    this._clampDraftEndFrame();
    this._syncTabUi();
    this._renderBody();
    await this.load();
  }

  deactivateWorkspace({ restoreFocus = false, notifyClose = false } = {}) {
    if (!this.isWorkspaceActive) return;
    this.isWorkspaceActive = false;
    this._loadSeq += 1;
    this._compareSeq += 1;
    this._inlineConfirm = null;
    window.removeEventListener('keydown', this._keyHandler, true);
    this._dialog.classList.remove('is-workspace');
    this._dialog.setAttribute('role', 'dialog');
    this._dialog.setAttribute('aria-modal', 'true');
    if (this._backdrop && this._dialog.parentNode !== this._backdrop) {
      this._backdrop.appendChild(this._dialog);
    }
    this._workspaceHostEl = null;
    if (this._bodyEl) clearEl(this._bodyEl);
    this._syncCloseButtonPresentation();
    const target = this._restoreFocusEl;
    this._restoreFocusEl = null;
    if (restoreFocus && target && typeof target.focus === 'function' && target.isConnected) {
      target.focus();
    }
    if (notifyClose) {
      this._onClose?.();
    }
  }

  async open({ tab = null, restoreFocusEl = null } = {}) {
    if (this.isWorkspaceActive) {
      this.deactivateWorkspace({ restoreFocus: false, notifyClose: false });
    }
    if (tab && TABS.includes(tab)) this._activeTab = tab;
    this._restoreFocusEl = restoreFocusEl || document.activeElement;
    this.isModalOpen = true;
    this._dialog.classList.remove('is-workspace');
    this._dialog.setAttribute('role', 'dialog');
    this._dialog.setAttribute('aria-modal', 'true');
    if (this._backdrop && this._dialog.parentNode !== this._backdrop) {
      this._backdrop.appendChild(this._dialog);
    }
    this._syncCloseButtonPresentation();
    this._backdrop.hidden = false;
    window.addEventListener('keydown', this._keyHandler, true);
    this._clampDraftEndFrame();
    this._syncTabUi();
    this._renderBody();
    await this.load();
    if (this.isModalOpen && !this._inlineConfirm && !this._dialog?.contains(document.activeElement)) {
      this._closeBtn?.focus();
    }
  }

  close({ restoreFocus = true, notifyClose = true } = {}) {
    if (this.isWorkspaceActive) {
      this.deactivateWorkspace({ restoreFocus, notifyClose });
      return;
    }
    if (!this.isModalOpen) return;
    this.isModalOpen = false;
    this._loadSeq += 1;
    this._compareSeq += 1;
    this._inlineConfirm = null;
    this._backdrop.hidden = true;
    if (this._bodyEl) clearEl(this._bodyEl);
    window.removeEventListener('keydown', this._keyHandler, true);
    const target = this._restoreFocusEl;
    this._restoreFocusEl = null;
    if (restoreFocus && target && typeof target.focus === 'function' && target.isConnected) {
      target.focus();
    }
    if (notifyClose) {
      this._onClose?.();
    }
  }

  setTab(tabId) {
    if (!TABS.includes(tabId)) return;
    this._activeTab = tabId;
    this._inlineConfirm = null;
    this._syncTabUi();
    this._renderBody();
    if (tabId === 'compare' && this._compareJobIdA && this._compareJobIdB && !this._compareData && !this._compareLoading && !this._compareError) {
      this._runCompare();
    }
  }

  _syncTabUi() {
    if (!this._tabsBar) return;
    for (const btn of this._tabsBar.querySelectorAll('[data-rq-tab]')) {
      const act = btn.dataset.rqTab === this._activeTab;
      btn.classList.toggle('is-active', act);
      btn.setAttribute('aria-selected', String(act));
      btn.setAttribute('tabindex', act ? '0' : '-1');
      btn.textContent = t(`w12.render.tab.${btn.dataset.rqTab}`);
    }
  }

  refreshLanguage() {
    if (this._titleEl) this._titleEl.textContent = t('w12.render.title');
    this._syncCloseButtonPresentation();
    if (this._tabsBar) this._tabsBar.setAttribute('aria-label', t('w12.render.tabsAria'));
    this._syncTabUi();
    this._updateSummary();
    if (this.isOpen) this._renderBody();
  }

  handleServerUpdate(payload = null) {
    if (payload?.queue) {
      const prevCompletedCount = (this._queue?.history || []).filter((h) => h.status === 'completed').length;
      this._queue = payload.queue;
      const nextCompleted = (this._queue?.history || []).filter((h) => h.status === 'completed');
      this._syncCompareDefaults();
      this._updateSummary();
      if (!this.isOpen) return;

      const action = payload.action || '';
      if (action === 'job-progress') {
        if (this._activeTab === 'queue') {
          const updatedInPlace = this._patchQueueRowProgress(payload.jobId);
          if (!updatedInPlace) this._renderBody();
        }
        return;
      }
      if (this._activeTab === 'new') {
        if (action === 'preset-created' || action === 'preset-deleted') {
          this._renderBody();
        } else {
          this._refreshPreviewPath();
        }
        return;
      }
      if (this._activeTab === 'history') {
        if (new Set(['job-completed', 'job-failed', 'job-cancelled', 'history-cleared', 'job-deleted', 'settings-updated']).has(action)) {
          this._renderBody();
        }
        return;
      }
      if (this._activeTab === 'compare') {
        const aMissing = this._compareJobIdA && !nextCompleted.some((h) => h.id === this._compareJobIdA);
        const bMissing = this._compareJobIdB && !nextCompleted.some((h) => h.id === this._compareJobIdB);
        if ((prevCompletedCount === 0 && nextCompleted.length > 0) || aMissing || bMissing) {
          this._compareData = null;
          this._renderBody();
        }
        return;
      }
      this._renderBody();
      return;
    }
    if (this.isOpen) {
      this.load().catch(() => {});
    }
  }

  _patchQueueRowProgress(jobId) {
    if (!this._bodyEl || !jobId) return false;
    const job = (this._queue?.jobs || []).find((j) => j.id === jobId);
    if (!job) return false;
    const row = this._bodyEl.querySelector(`[data-job-id="${CSS.escape ? CSS.escape(jobId) : jobId}"]`);
    if (!row) return false;
    const pct = Math.round(Math.max(0, Math.min(1, Number(job.progress) || 0)) * 100);
    const prog = row.querySelector('progress.fm-w12-rq-progress');
    if (prog) {
      prog.setAttribute('value', String(pct));
      prog.value = pct;
      prog.setAttribute('aria-label', `${job.id} ${pct}%`);
    }
    const pctEl = row.querySelector('.fm-w12-rq-pct');
    if (pctEl) pctEl.textContent = `${pct}%`;
    const pill = row.querySelector('.fm-w12-rq-row-top .fm-w12-rq-pill');
    if (pill) pill.textContent = `${statusLabel(job.status)} · ${stageLabel(job.stage)}`;
    return true;
  }

  _presetDisplayName(presetId) {
    if (!presetId) return '';
    const preset = (this._queue?.presets || []).find((p) => p.id === presetId);
    if (preset) return presetLabel(preset);
    return nfc(presetId);
  }

  _updateSummary() {
    if (!this._summaryEl) return;
    const q = this._queue;
    if (!q) {
      this._summaryEl.textContent = '';
      return;
    }
    const parts = [];
    if (q.paused) parts.push(t('w12.render.pausedBadge'));
    parts.push(t('w12.render.summaryCounts', { queued: q.jobs?.length || 0, history: q.history?.length || 0 }));
    this._summaryEl.textContent = nfc(parts.join(' · '));
  }

  _syncCompareDefaults() {
    const completed = (this._queue?.history || []).filter((h) => h.status === 'completed');
    if (completed.length >= 1 && !completed.some((h) => h.id === this._compareJobIdA)) {
      this._compareJobIdA = completed[0].id;
    }
    if (completed.length >= 2 && !completed.some((h) => h.id === this._compareJobIdB)) {
      this._compareJobIdB = completed[1].id;
    } else if (completed.length === 1 && !this._compareJobIdB) {
      this._compareJobIdB = completed[0].id;
    }
  }

  async load() {
    const seq = ++this._loadSeq;
    const res = await fetch('/api/render-queue', { cache: 'no-store', headers: this._headers(false) });
    if (seq !== this._loadSeq) return;
    const data = await res.json().catch(() => ({}));
    if (seq !== this._loadSeq) return;
    if (!res.ok) {
      this._onStatus(data.error || `HTTP ${res.status}`, 'error');
      return;
    }
    this._queue = data.queue || null;
    this._sceneMeta = data.sceneMeta || this._getSceneMeta() || null;
    if (this._queue) {
      this._draft.namingTemplate = this._queue.namingTemplate || '{scene}_{preset}_{seq}';
      this._draft.outputSubdir = this._queue.outputSubdir || 'renders';
      const maxF = Math.max(0, (this._sceneMeta?.durationInFrames || 1) - 1);
      if (this._draft.endFrame === null || this._draft.endFrame === undefined || this._draft.endFrame > maxF) {
        this._draft.endFrame = maxF;
      }
    }
    this._syncCompareDefaults();
    this._updateSummary();
    if (this.isOpen) this._renderBody();
  }

  async _mutate(url, method, body = null, okMsgKey = null) {
    if (this._mutating) return null;
    this._mutating = true;
    try {
      const res = await fetch(url, {
        method,
        headers: this._headers(Boolean(body)),
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        this._onStatus(data.error || `HTTP ${res.status}`, 'error');
        return null;
      }
      if (data.queue) {
        this._queue = data.queue;
        this._syncCompareDefaults();
        this._updateSummary();
      }
      if (okMsgKey) this._onStatus(t(okMsgKey), 'info');
      if (this.isOpen) this._renderBody();
      return data;
    } catch (err) {
      this._onStatus(err?.message || t('w12.render.errorGeneric'), 'error');
      return null;
    } finally {
      this._mutating = false;
    }
  }

  async _runCompare() {
    if (!this._compareJobIdA || !this._compareJobIdB) return;
    const seq = ++this._compareSeq;
    this._compareLoading = true;
    this._compareError = null;
    try {
      const res = await fetch('/api/render-queue/compare', {
        method: 'POST',
        headers: this._headers(true),
        body: JSON.stringify({ jobIdA: this._compareJobIdA, jobIdB: this._compareJobIdB }),
      });
      if (seq !== this._compareSeq) return;
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data.error || `HTTP ${res.status}`;
        this._compareError = msg;
        this._compareData = null;
        this._onStatus(msg, 'error');
        return;
      }
      this._compareData = data.comparison || null;
      this._compareError = null;
    } catch (err) {
      if (seq !== this._compareSeq) return;
      const msg = err?.message || t('w12.render.errorGeneric');
      this._compareError = msg;
      this._compareData = null;
      this._onStatus(msg, 'error');
    } finally {
      if (seq === this._compareSeq) {
        this._compareLoading = false;
        if (this.isOpen && this._activeTab === 'compare') {
          if (this._bodyEl?.querySelector('#w12-rq-cmp-results')) {
            this._renderCompareResults();
          } else {
            this._renderBody();
          }
        }
      }
    }
  }

  _applyPresetToDraft(presetId) {
    const p = (this._queue?.presets || []).find((x) => x.id === presetId);
    if (!p) return;
    this._draft.presetId = p.id;
    this._draft.format = p.format;
    this._draft.scope = p.scope;
    if (p.width) this._draft.width = p.width;
    if (p.height) this._draft.height = p.height;
    if (p.fps) this._draft.fps = p.fps;
    if (p.crf !== null && p.crf !== undefined) this._draft.crf = p.crf;
    this._draft.includeAudio = Boolean(p.includeAudio);
    this._draft.mastering = Boolean(p.mastering);
  }

  _previewFileName() {
    const q = this._queue;
    const meta = this._sceneMeta || this._getSceneMeta() || {};
    const tpl = this._draft.namingTemplate || '{scene}_{preset}_{seq}';
    const sub = this._draft.outputSubdir || 'renders';
    const nextSeq = String(Number.isInteger(q?.nextJobSeq) ? q.nextJobSeq : ((q?.jobs?.length || 0) + (q?.history?.length || 0) + 1)).padStart(4, '0');
    const tokens = {
      project: sanitizeTokenPreview(q?.projectId || 'standalone', 'standalone'),
      scene: sanitizeTokenPreview(meta.id || 'scene', 'scene'),
      preset: sanitizeTokenPreview(this._draft.presetId || this._draft.format, 'custom'),
      format: sanitizeTokenPreview(this._draft.format, 'mp4'),
      seq: nextSeq,
      width: this._draft.width ? String(this._draft.width) : 'na',
      height: this._draft.height ? String(this._draft.height) : 'na',
      fps: this._draft.fps ? String(this._draft.fps) : 'na',
    };
    const hasSeqToken = /\{\s*seq\s*\}/.test(tpl);
    const rendered = tpl.replace(/\{([^}]+)\}/g, (_, k) => tokens[k.trim()] ?? '');
    let base = sanitizeTokenPreview(rendered, `render_${nextSeq}`);
    if (!hasSeqToken) {
      const maxPrefix = Math.max(1, 80 - (nextSeq.length + 1));
      base = sanitizeTokenPreview(`${base.slice(0, maxPrefix).replace(/_+$/g, '')}_${nextSeq}`, `render_${nextSeq}`);
    }
    const ext = this._draft.format === 'mp4'
      ? '.mp4'
      : (this._draft.format === 'png-thumbnail' ? '.png'
        : (this._draft.format === 'png-sequence' ? '_frames/frame_000000.png'
          : (this._draft.format === 'wav' ? '.wav' : '.tar.gz')));
    return nfc(`${sub}/${base}${ext}`);
  }

  _renderInlineConfirm(container) {
    if (!this._inlineConfirm) return;
    const box = el('div', 'fm-w12-inline-confirm', { role: 'alertdialog' });
    const msg = el('span', 'fm-w12-inline-confirm-text', {
      text: t('w12.render.confirmDelete', { label: this._inlineConfirm.label }),
    });
    const actions = el('div', 'fm-w12-inline-confirm-actions');
    const cancelBtn = el('button', 'fm-w12-btn fm-w12-btn-sm', {
      type: 'button',
      text: t('w12.render.cancelAction'),
    });
    const confirmBtn = el('button', 'fm-w12-btn fm-w12-btn-sm fm-w12-btn-danger', {
      type: 'button',
      text: t('w12.render.confirmAction'),
    });
    cancelBtn.addEventListener('click', () => {
      this._inlineConfirm = null;
      this._renderBody();
      this._restoreAfterConfirm();
    });
    confirmBtn.addEventListener('click', async () => {
      const target = this._inlineConfirm;
      this._inlineConfirm = null;
      if (target.kind === 'preset') {
        await this._mutate(`/api/render-queue/presets/${encodeURIComponent(target.id)}`, 'DELETE', null, 'w12.render.msgPresetDeleted');
      } else if (target.kind === 'job') {
        await this._mutate(`/api/render-queue/jobs/${encodeURIComponent(target.id)}`, 'DELETE', null, 'w12.render.msgJobDeleted');
      } else if (target.kind === 'clear-history') {
        await this._mutate('/api/render-queue/clear-finished', 'POST', {}, 'w12.render.msgHistoryCleared');
      }
      this._restoreAfterConfirm();
    });
    actions.appendChild(cancelBtn);
    actions.appendChild(confirmBtn);
    box.appendChild(msg);
    box.appendChild(actions);
    container.appendChild(box);
    queueMicrotask(() => {
      if (this.isOpen && this._inlineConfirm && cancelBtn.isConnected) cancelBtn.focus();
    });
  }

  _renderBody() {
    if (!this._bodyEl) return;
    clearEl(this._bodyEl);
    this._renderInlineConfirm(this._bodyEl);

    if (!this._queue) {
      this._bodyEl.appendChild(el('p', 'fm-w12-rq-empty', { text: t('w12.render.loading') }));
      return;
    }

    if (this._activeTab === 'new') this._renderNewTab(this._bodyEl);
    else if (this._activeTab === 'queue') this._renderQueueTab(this._bodyEl);
    else if (this._activeTab === 'history') this._renderHistoryTab(this._bodyEl);
    else if (this._activeTab === 'compare') this._renderCompareTab(this._bodyEl);
  }

  _renderNewTab(root) {
    const q = this._queue;
    const grid = el('div', 'fm-w12-rq-new-grid');

    // Left column: Presets catalog & batch selector
    const left = el('section', 'fm-w12-rq-section');
    left.appendChild(el('h3', 'fm-w12-rq-sec-title', { text: t('w12.render.presetsTitle') }));
    const presetList = el('div', 'fm-w12-rq-preset-grid');
    for (const preset of q.presets || []) {
      const card = el('div', `fm-w12-rq-preset-card${this._draft.presetId === preset.id ? ' is-selected' : ''}`);
      const pickBtn = el('button', 'fm-w12-rq-preset-pick', {
        type: 'button',
        'data-preset-id': preset.id,
      });
      const pName = el('span', 'fm-w12-rq-preset-name', { text: presetLabel(preset) });
      const dims = preset.width && preset.height ? `${preset.width}×${preset.height}` : formatLabel(preset.format);
      const pMeta = el('span', 'fm-w12-rq-preset-meta', {
        text: `${dims}${preset.fps ? ` · ${preset.fps}fps` : ''}${preset.builtIn ? '' : ` · ${t('w12.render.customBadge')}`}`,
      });
      pickBtn.appendChild(pName);
      pickBtn.appendChild(pMeta);
      pickBtn.addEventListener('click', () => {
        this._applyPresetToDraft(preset.id);
        this._renderBody();
      });

      const foot = el('div', 'fm-w12-rq-preset-foot');
      const chkId = `w12-rq-batch-${preset.id}`;
      const chkLabel = el('label', 'fm-w12-rq-check-lbl', { for: chkId });
      const chk = el('input', '', { id: chkId, type: 'checkbox' });
      chk.checked = this._selectedBatchPresets.has(preset.id);
      chk.addEventListener('change', () => {
        if (chk.checked) this._selectedBatchPresets.add(preset.id);
        else this._selectedBatchPresets.delete(preset.id);
        const batchBtn = this._bodyEl?.querySelector('#w12-rq-enqueue-batch-btn');
        if (batchBtn) {
          batchBtn.disabled = this._selectedBatchPresets.size === 0;
          batchBtn.textContent = t('w12.render.enqueueBatch', { count: this._selectedBatchPresets.size });
        }
      });
      chkLabel.appendChild(chk);
      chkLabel.appendChild(el('span', '', { text: t('w12.render.batchPick') }));
      foot.appendChild(chkLabel);

      if (!preset.builtIn) {
        const delBtn = el('button', 'fm-w12-btn fm-w12-btn-xs fm-w12-btn-danger', {
          type: 'button',
          'data-rq-delete-preset': preset.id,
          text: t('w12.render.delete'),
        });
        delBtn.addEventListener('click', () => {
          this._confirmRestoreSelector = `[data-rq-delete-preset="${preset.id}"]`;
          this._inlineConfirm = { kind: 'preset', id: preset.id, label: presetLabel(preset) };
          this._renderBody();
        });
        foot.appendChild(delBtn);
      }

      card.appendChild(pickBtn);
      card.appendChild(foot);
      presetList.appendChild(card);
    }
    left.appendChild(presetList);

    // Save custom preset form
    const savePresetBox = el('div', 'fm-w12-rq-save-preset');
    savePresetBox.appendChild(el('h4', 'fm-w12-rq-subhead', { text: t('w12.render.saveCustomPreset') }));
    const presetFormRow = el('div', 'fm-w12-rq-form-row2');
    const idLbl = el('label', 'fm-w12-rq-field', { for: 'w12-rq-new-preset-id' });
    idLbl.appendChild(el('span', 'fm-w12-rq-label', { text: t('w12.render.presetId') }));
    const idInput = el('input', 'fm-w12-input', {
      id: 'w12-rq-new-preset-id',
      type: 'text',
      placeholder: 'my-draft-720p',
    });
    idInput.value = this._draft.newPresetId;
    idInput.addEventListener('input', () => { this._draft.newPresetId = idInput.value; });
    idLbl.appendChild(idInput);

    const nameLbl = el('label', 'fm-w12-rq-field', { for: 'w12-rq-new-preset-label' });
    nameLbl.appendChild(el('span', 'fm-w12-rq-label', { text: t('w12.render.presetLabel') }));
    const nameInput = el('input', 'fm-w12-input', {
      id: 'w12-rq-new-preset-label',
      type: 'text',
      placeholder: t('w12.render.presetLabelPlaceholder'),
    });
    nameInput.value = this._draft.newPresetLabel;
    nameInput.addEventListener('input', () => { this._draft.newPresetLabel = nameInput.value; });
    nameLbl.appendChild(nameInput);

    presetFormRow.appendChild(idLbl);
    presetFormRow.appendChild(nameLbl);
    savePresetBox.appendChild(presetFormRow);

    const savePresetBtn = el('button', 'fm-w12-btn fm-w12-btn-sm', {
      id: 'w12-rq-save-preset-btn',
      type: 'button',
      text: t('w12.render.savePresetBtn'),
    });
    savePresetBtn.addEventListener('click', async () => {
      const res = await this._mutate('/api/render-queue/presets', 'POST', {
        id: this._draft.newPresetId.trim(),
        label: this._draft.newPresetLabel.trim(),
        format: this._draft.format,
        scope: this._draft.scope,
        width: this._draft.format === 'wav' || this._draft.format === 'bundle' ? null : Number(this._draft.width),
        height: this._draft.format === 'wav' || this._draft.format === 'bundle' ? null : Number(this._draft.height),
        fps: this._draft.format === 'bundle' ? null : Number(this._draft.fps),
        crf: this._draft.format === 'mp4' ? Number(this._draft.crf) : null,
        includeAudio: Boolean(this._draft.includeAudio),
        mastering: Boolean(this._draft.mastering),
      }, 'w12.render.msgPresetSaved');
      if (res) {
        this._draft.newPresetId = '';
        this._draft.newPresetLabel = '';
        this._renderBody();
      }
    });
    savePresetBox.appendChild(savePresetBtn);
    left.appendChild(savePresetBox);

    // Right column: Job overrides, scope, naming template & enqueue actions
    const right = el('section', 'fm-w12-rq-section');
    right.appendChild(el('h3', 'fm-w12-rq-sec-title', { text: t('w12.render.jobConfigTitle') }));

    const row1 = el('div', 'fm-w12-rq-form-row2');
    row1.appendChild(this._makeSelectField('w12-rq-format', t('w12.render.formatLabel'), FORMAT_OPTIONS.map((f) => ({ value: f, label: formatLabel(f) })), this._draft.format, (v) => {
      this._draft.format = v;
      this._renderBody();
    }));
    row1.appendChild(this._makeSelectField('w12-rq-scope', t('w12.render.scopeLabel'), SCOPE_OPTIONS.map((s) => ({ value: s, label: scopeLabel(s) })), this._draft.scope, (v) => {
      this._draft.scope = v;
      this._renderBody();
    }));
    right.appendChild(row1);

    if (this._draft.format !== 'wav' && this._draft.format !== 'bundle') {
      const dimsRow = el('div', 'fm-w12-rq-form-row3');
      dimsRow.appendChild(this._makeNumberField('w12-rq-width', t('w12.render.width'), this._draft.width, 64, 7680, 2, (v) => {
        this._draft.width = v;
        this._refreshPreviewPath();
      }));
      dimsRow.appendChild(this._makeNumberField('w12-rq-height', t('w12.render.height'), this._draft.height, 64, 7680, 2, (v) => {
        this._draft.height = v;
        this._refreshPreviewPath();
      }));
      dimsRow.appendChild(this._makeNumberField('w12-rq-fps', t('w12.render.fps'), this._draft.fps, 1, 120, 1, (v) => {
        this._draft.fps = v;
        this._refreshPreviewPath();
      }));
      right.appendChild(dimsRow);
    }

    if (this._draft.format === 'mp4') {
      const crfRow = el('div', 'fm-w12-rq-form-row2');
      crfRow.appendChild(this._makeNumberField('w12-rq-crf', t('w12.render.crf'), this._draft.crf, 0, 51, 1, (v) => {
        this._draft.crf = v;
      }));
      const flags = el('div', 'fm-w12-rq-flags');
      flags.appendChild(this._makeCheckField('w12-rq-audio', t('w12.render.includeAudio'), this._draft.includeAudio, (v) => {
        this._draft.includeAudio = v;
      }));
      flags.appendChild(this._makeCheckField('w12-rq-mastering', t('w12.render.mastering'), this._draft.mastering, (v) => {
        this._draft.mastering = v;
      }));
      crfRow.appendChild(flags);
      right.appendChild(crfRow);
    } else if (this._draft.format === 'wav') {
      const flags = el('div', 'fm-w12-rq-flags');
      flags.appendChild(this._makeCheckField('w12-rq-mastering', t('w12.render.mastering'), this._draft.mastering, (v) => {
        this._draft.mastering = v;
      }));
      right.appendChild(flags);
    }

    const maxF = Math.max(0, (this._sceneMeta?.durationInFrames || 1) - 1);
    if (this._draft.scope === 'range') {
      const rRow = el('div', 'fm-w12-rq-form-row2');
      rRow.appendChild(this._makeNumberField('w12-rq-start', t('w12.render.startFrame'), this._draft.startFrame, 0, maxF, 1, (v) => {
        this._draft.startFrame = v;
      }));
      rRow.appendChild(this._makeNumberField('w12-rq-end', t('w12.render.endFrame'), this._draft.endFrame ?? maxF, 0, maxF, 1, (v) => {
        this._draft.endFrame = v;
      }));
      right.appendChild(rRow);
    } else if (this._draft.scope === 'frame') {
      right.appendChild(this._makeNumberField('w12-rq-frame', t('w12.render.frameIndex'), this._draft.frame, 0, maxF, 1, (v) => {
        this._draft.frame = v;
      }));
    } else if (this._draft.scope === 'section') {
      const sLbl = el('label', 'fm-w12-rq-field', { for: 'w12-rq-section' });
      sLbl.appendChild(el('span', 'fm-w12-rq-label', { text: t('w12.render.sectionLabel') }));
      const sInput = el('input', 'fm-w12-input', { id: 'w12-rq-section', type: 'text', placeholder: 'intro' });
      sInput.value = this._draft.section;
      sInput.addEventListener('input', () => { this._draft.section = sInput.value; });
      sLbl.appendChild(sInput);
      right.appendChild(sLbl);
    } else if (this._draft.scope === 'sequence' && !q.projectId) {
      right.appendChild(el('p', 'fm-w12-rq-warn', { text: t('w12.render.projectRequiredNote') }));
    }

    if (this._draft.format === 'bundle' && !q.projectId) {
      right.appendChild(el('p', 'fm-w12-rq-warn', { text: t('w12.render.projectRequiredNote') }));
    }

    const tplRow = el('div', 'fm-w12-rq-form-row2');
    const tLbl = el('label', 'fm-w12-rq-field', { for: 'w12-rq-template' });
    tLbl.appendChild(el('span', 'fm-w12-rq-label', { text: t('w12.render.namingTemplate') }));
    const tInput = el('input', 'fm-w12-input fm-w12-mono', { id: 'w12-rq-template', type: 'text' });
    tInput.value = this._draft.namingTemplate;
    tInput.addEventListener('input', () => {
      this._draft.namingTemplate = tInput.value;
      this._refreshPreviewPath();
    });
    tLbl.appendChild(tInput);

    const dirLbl = el('label', 'fm-w12-rq-field', { for: 'w12-rq-subdir' });
    dirLbl.appendChild(el('span', 'fm-w12-rq-label', { text: t('w12.render.outputSubdir') }));
    const dirInput = el('input', 'fm-w12-input fm-w12-mono', { id: 'w12-rq-subdir', type: 'text' });
    dirInput.value = this._draft.outputSubdir;
    dirInput.addEventListener('input', () => {
      this._draft.outputSubdir = dirInput.value;
      this._refreshPreviewPath();
    });
    dirLbl.appendChild(dirInput);
    tplRow.appendChild(tLbl);
    tplRow.appendChild(dirLbl);
    right.appendChild(tplRow);

    const previewBox = el('div', 'fm-w12-rq-preview-path');
    previewBox.appendChild(el('span', 'fm-w12-rq-label', { text: t('w12.render.outputPreview') }));
    const previewCode = el('code', 'fm-w12-mono', { id: 'w12-rq-output-preview', text: this._previewFileName() });
    previewBox.appendChild(previewCode);
    right.appendChild(previewBox);

    const actions = el('div', 'fm-w12-rq-actions');
    const enqueueBtn = el('button', 'fm-w12-btn fm-w12-btn-primary', {
      id: 'w12-rq-enqueue-btn',
      type: 'button',
      text: t('w12.render.enqueueSingle'),
    });
    enqueueBtn.addEventListener('click', async () => {
      const payload = this._buildDraftJobPayload();
      const res = await this._mutate('/api/render-queue/jobs', 'POST', payload, 'w12.render.msgEnqueued');
      if (res) this.setTab('queue');
    });

    const batchBtn = el('button', 'fm-w12-btn', {
      id: 'w12-rq-enqueue-batch-btn',
      type: 'button',
      disabled: this._selectedBatchPresets.size === 0,
      text: t('w12.render.enqueueBatch', { count: this._selectedBatchPresets.size }),
    });
    batchBtn.addEventListener('click', async () => {
      if (this._selectedBatchPresets.size === 0) return;
      const res = await this._mutate('/api/render-queue/jobs', 'POST', {
        presetIds: Array.from(this._selectedBatchPresets),
        namingTemplate: this._draft.namingTemplate,
        outputSubdir: this._draft.outputSubdir,
      }, 'w12.render.msgEnqueued');
      if (res) {
        this._selectedBatchPresets.clear();
        this.setTab('queue');
      }
    });

    const saveSettingsBtn = el('button', 'fm-w12-btn fm-w12-btn-sm', {
      id: 'w12-rq-save-settings-btn',
      type: 'button',
      text: t('w12.render.saveSettings'),
    });
    saveSettingsBtn.addEventListener('click', async () => {
      await this._mutate('/api/render-queue/settings', 'PATCH', {
        namingTemplate: this._draft.namingTemplate,
        outputSubdir: this._draft.outputSubdir,
      }, 'w12.render.msgSettingsSaved');
    });

    actions.appendChild(enqueueBtn);
    actions.appendChild(batchBtn);
    actions.appendChild(saveSettingsBtn);
    right.appendChild(actions);

    grid.appendChild(left);
    grid.appendChild(right);
    root.appendChild(grid);
  }

  _buildDraftJobPayload() {
    const d = this._draft;
    const payload = {
      presetId: d.presetId,
      format: d.format,
      scope: d.scope,
      namingTemplate: d.namingTemplate,
      outputSubdir: d.outputSubdir,
    };
    if (d.format !== 'wav' && d.format !== 'bundle') {
      payload.width = Number(d.width);
      payload.height = Number(d.height);
    }
    if (d.format !== 'bundle') payload.fps = Number(d.fps);
    if (d.format === 'mp4') {
      payload.crf = Number(d.crf);
      payload.includeAudio = Boolean(d.includeAudio);
      payload.mastering = Boolean(d.mastering);
    } else if (d.format === 'wav') {
      payload.includeAudio = true;
      payload.mastering = Boolean(d.mastering);
    }
    if (d.scope === 'range') {
      payload.startFrame = Number(d.startFrame);
      payload.endFrame = Number(d.endFrame ?? Math.max(0, (this._sceneMeta?.durationInFrames || 1) - 1));
    } else if (d.scope === 'frame') {
      payload.frame = Number(d.frame);
    } else if (d.scope === 'section') {
      payload.section = d.section.trim();
    }
    return payload;
  }

  _refreshPreviewPath() {
    const elPrev = this._bodyEl?.querySelector('#w12-rq-output-preview');
    if (elPrev) elPrev.textContent = this._previewFileName();
  }

  _makeSelectField(id, labelText, options, value, onChange) {
    const lbl = el('label', 'fm-w12-rq-field', { for: id });
    lbl.appendChild(el('span', 'fm-w12-rq-label', { text: labelText }));
    const sel = el('select', 'fm-w12-select', { id });
    for (const opt of options) {
      const o = el('option', '', { value: opt.value, text: opt.label });
      if (opt.value === value) o.selected = true;
      sel.appendChild(o);
    }
    sel.addEventListener('change', () => onChange(sel.value));
    lbl.appendChild(sel);
    return lbl;
  }

  _makeNumberField(id, labelText, value, min, max, step, onChange) {
    const lbl = el('label', 'fm-w12-rq-field', { for: id });
    lbl.appendChild(el('span', 'fm-w12-rq-label', { text: labelText }));
    const inp = el('input', 'fm-w12-input fm-w12-mono', { id, type: 'number', min, max, step });
    inp.value = String(value ?? min);
    inp.addEventListener('input', () => {
      const n = Number(inp.value);
      if (Number.isFinite(n)) onChange(n);
    });
    lbl.appendChild(inp);
    return lbl;
  }

  _makeCheckField(id, labelText, checked, onChange) {
    const lbl = el('label', 'fm-w12-rq-check-lbl', { for: id });
    const chk = el('input', '', { id, type: 'checkbox' });
    chk.checked = Boolean(checked);
    chk.addEventListener('change', () => onChange(chk.checked));
    lbl.appendChild(chk);
    lbl.appendChild(el('span', '', { text: labelText }));
    return lbl;
  }

  _renderQueueTab(root) {
    const q = this._queue;
    const bar = el('div', 'fm-w12-rq-toolbar');
    const stateBadge = el('span', `fm-w12-rq-pill${q.paused ? ' is-paused' : (q.busy ? ' is-running' : '')}`, {
      text: q.paused ? t('w12.render.pausedBadge') : (q.busy ? t('w12.render.runningBadge') : t('w12.render.idleBadge')),
    });
    bar.appendChild(stateBadge);

    const pauseBtn = el('button', 'fm-w12-btn fm-w12-btn-sm', {
      id: 'w12-rq-pause-resume-btn',
      type: 'button',
      text: q.paused ? t('w12.render.resumeQueue') : t('w12.render.pauseQueue'),
    });
    pauseBtn.addEventListener('click', () => {
      this._mutate(
        q.paused ? '/api/render-queue/resume' : '/api/render-queue/pause',
        'POST',
        {},
        q.paused ? 'w12.render.msgResumed' : 'w12.render.msgPaused',
      );
    });
    bar.appendChild(pauseBtn);
    root.appendChild(bar);

    const jobs = q.jobs || [];
    if (jobs.length === 0) {
      root.appendChild(el('p', 'fm-w12-rq-empty', { text: t('w12.render.queueEmpty') }));
      return;
    }

    const list = el('div', 'fm-w12-rq-list');
    jobs.forEach((job, idx) => {
      const row = el('div', `fm-w12-rq-row is-${job.status}`, { 'data-job-id': job.id });
      const main = el('div', 'fm-w12-rq-row-main');
      const top = el('div', 'fm-w12-rq-row-top');
      top.appendChild(el('span', 'fm-w12-mono fm-w12-rq-job-id', { text: job.id }));
      top.appendChild(el('span', 'fm-w12-rq-job-label', { text: job.label || job.presetId }));
      top.appendChild(el('span', 'fm-w12-rq-pill', { text: `${statusLabel(job.status)} · ${stageLabel(job.stage)}` }));
      main.appendChild(top);

      const dims = job.width && job.height ? `${job.width}×${job.height}` : formatLabel(job.format);
      main.appendChild(el('div', 'fm-w12-rq-row-meta fm-w12-mono', {
        text: `${dims}${job.fps ? ` · ${job.fps}fps` : ''} · ${scopeLabel(job.scope)} · ${job.outputRelPath}`,
      }));

      const pct = Math.round(Math.max(0, Math.min(1, Number(job.progress) || 0)) * 100);
      const progWrap = el('div', 'fm-w12-rq-prog-wrap');
      const prog = el('progress', 'fm-w12-rq-progress', { max: '100', value: String(pct) });
      prog.setAttribute('aria-label', `${job.id} ${pct}%`);
      progWrap.appendChild(prog);
      progWrap.appendChild(el('span', 'fm-w12-mono fm-w12-rq-pct', { text: `${pct}%` }));
      main.appendChild(progWrap);

      const acts = el('div', 'fm-w12-rq-row-actions');
      if (job.status === 'queued') {
        const upBtn = el('button', 'fm-w12-btn fm-w12-btn-xs', {
          type: 'button',
          disabled: idx === 0 || jobs[idx - 1]?.status === 'running',
          'aria-label': t('w12.render.moveUp'),
          text: '↑',
        });
        upBtn.addEventListener('click', () => this._mutate(`/api/render-queue/jobs/${encodeURIComponent(job.id)}`, 'PATCH', { direction: 'up' }));
        const downBtn = el('button', 'fm-w12-btn fm-w12-btn-xs', {
          type: 'button',
          disabled: idx === jobs.length - 1,
          'aria-label': t('w12.render.moveDown'),
          text: '↓',
        });
        downBtn.addEventListener('click', () => this._mutate(`/api/render-queue/jobs/${encodeURIComponent(job.id)}`, 'PATCH', { direction: 'down' }));
        acts.appendChild(upBtn);
        acts.appendChild(downBtn);
      }

      const cancelBtn = el('button', 'fm-w12-btn fm-w12-btn-xs fm-w12-btn-danger', {
        type: 'button',
        text: t('w12.render.cancelJob'),
      });
      cancelBtn.addEventListener('click', () => this._mutate(`/api/render-queue/jobs/${encodeURIComponent(job.id)}/cancel`, 'POST', {}, 'w12.render.msgCancelled'));
      acts.appendChild(cancelBtn);

      if (job.status === 'queued') {
        const delBtn = el('button', 'fm-w12-btn fm-w12-btn-xs', {
          type: 'button',
          'data-rq-delete-job': job.id,
          text: t('w12.render.delete'),
        });
        delBtn.addEventListener('click', () => {
          this._confirmRestoreSelector = `[data-rq-delete-job="${job.id}"]`;
          this._inlineConfirm = { kind: 'job', id: job.id, label: job.id };
          this._renderBody();
        });
        acts.appendChild(delBtn);
      }

      row.appendChild(main);
      row.appendChild(acts);
      list.appendChild(row);
    });
    root.appendChild(list);
  }

  _renderHistoryTab(root) {
    const history = this._queue.history || [];
    const bar = el('div', 'fm-w12-rq-toolbar');
    bar.appendChild(el('span', 'fm-w12-rq-sec-title', { text: t('w12.render.historyCount', { count: history.length }) }));
    if (history.length > 0) {
      const clearBtn = el('button', 'fm-w12-btn fm-w12-btn-sm fm-w12-btn-danger', {
        id: 'w12-rq-clear-history-btn',
        type: 'button',
        text: t('w12.render.clearFinished'),
      });
      clearBtn.addEventListener('click', () => {
        this._confirmRestoreSelector = '#w12-rq-clear-history-btn';
        this._inlineConfirm = { kind: 'clear-history', id: 'all', label: t('w12.render.tab.history') };
        this._renderBody();
      });
      bar.appendChild(clearBtn);
    }
    root.appendChild(bar);

    if (history.length === 0) {
      root.appendChild(el('p', 'fm-w12-rq-empty', { text: t('w12.render.historyEmpty') }));
      return;
    }

    const previewItem = this._previewJobId ? history.find((h) => h.id === this._previewJobId && h.status === 'completed') : null;
    if (previewItem) {
      const pCard = el('div', 'fm-w12-rq-preview-card');
      const pHead = el('div', 'fm-w12-rq-preview-head');
      pHead.appendChild(el('span', 'fm-w12-mono', { text: `${previewItem.id} · ${previewItem.outputRelPath}` }));
      const closePrev = el('button', 'fm-w12-btn fm-w12-btn-xs', { type: 'button', text: t('w12.render.closePreview') });
      closePrev.addEventListener('click', () => { this._previewJobId = null; this._renderBody(); });
      pHead.appendChild(closePrev);
      pCard.appendChild(pHead);
      const url = `/api/render-queue/output?jobId=${encodeURIComponent(previewItem.id)}&variant=preview`;
      if (previewItem.format === 'mp4') {
        const vid = el('video', 'fm-w12-rq-media-preview', { src: url, controls: true, preload: 'metadata' });
        pCard.appendChild(vid);
      } else if (previewItem.format === 'png-thumbnail' || previewItem.format === 'png-sequence') {
        const img = el('img', 'fm-w12-rq-media-preview', { src: url, alt: previewItem.outputName || previewItem.id });
        pCard.appendChild(img);
      } else if (previewItem.format === 'wav') {
        const aud = el('audio', 'fm-w12-rq-audio-preview', { src: url, controls: true, preload: 'metadata' });
        pCard.appendChild(aud);
      } else {
        pCard.appendChild(el('p', 'fm-w12-rq-empty', { text: t('w12.render.noVisualPreview') }));
      }
      root.appendChild(pCard);
    }

    const list = el('div', 'fm-w12-rq-list');
    for (const item of history) {
      const row = el('div', `fm-w12-rq-row is-${item.status}`, { 'data-history-job-id': item.id });
      const main = el('div', 'fm-w12-rq-row-main');
      const top = el('div', 'fm-w12-rq-row-top');
      top.appendChild(el('span', 'fm-w12-mono fm-w12-rq-job-id', { text: item.id }));
      top.appendChild(el('span', 'fm-w12-rq-job-label', { text: item.label || item.presetId }));
      top.appendChild(el('span', `fm-w12-rq-pill is-${item.status}`, { text: statusLabel(item.status) }));
      main.appendChild(top);

      const shaShort = item.sha256 ? item.sha256.slice(0, 12) : '—';
      const dims = item.width && item.height ? `${item.width}×${item.height}` : formatLabel(item.format);
      main.appendChild(el('div', 'fm-w12-rq-row-meta fm-w12-mono', {
        text: `${dims} · ${formatBytes(item.byteSize)} · sha256:${shaShort} · ${item.outputRelPath}`,
      }));

      if (item.error) {
        const hint = item.diagnosticHint ? ` (${t(`w12.render.${item.diagnosticHint}`)})` : '';
        main.appendChild(el('div', 'fm-w12-rq-error', { text: `${item.error}${hint}` }));
      }

      const acts = el('div', 'fm-w12-rq-row-actions');
      if (item.status === 'completed') {
        const prevBtn = el('button', 'fm-w12-btn fm-w12-btn-xs', {
          type: 'button',
          text: t('w12.render.preview'),
        });
        prevBtn.addEventListener('click', () => {
          this._previewJobId = item.id;
          this._renderBody();
        });
        const pickABtn = el('button', 'fm-w12-btn fm-w12-btn-xs', { type: 'button', text: t('w12.render.pickA') });
        pickABtn.addEventListener('click', () => {
          this._compareJobIdA = item.id;
          this._compareData = null;
          this._compareError = null;
          this.setTab('compare');
        });
        const pickBBtn = el('button', 'fm-w12-btn fm-w12-btn-xs', { type: 'button', text: t('w12.render.pickB') });
        pickBBtn.addEventListener('click', () => {
          this._compareJobIdB = item.id;
          this._compareData = null;
          this._compareError = null;
          this.setTab('compare');
        });
        acts.appendChild(prevBtn);
        acts.appendChild(pickABtn);
        acts.appendChild(pickBBtn);
      }

      const retryBtn = el('button', 'fm-w12-btn fm-w12-btn-xs', {
        type: 'button',
        text: item.status === 'completed' ? t('w12.render.rerun') : t('w12.render.retry'),
      });
      retryBtn.addEventListener('click', async () => {
        const res = await this._mutate(`/api/render-queue/jobs/${encodeURIComponent(item.id)}/retry`, 'POST', {}, 'w12.render.msgRetried');
        if (res) this.setTab('queue');
      });
      const delBtn = el('button', 'fm-w12-btn fm-w12-btn-xs fm-w12-btn-danger', {
        type: 'button',
        'data-rq-delete-job': item.id,
        text: t('w12.render.delete'),
      });
      delBtn.addEventListener('click', () => {
        this._confirmRestoreSelector = `[data-rq-delete-job="${item.id}"]`;
        this._inlineConfirm = { kind: 'job', id: item.id, label: item.id };
        this._renderBody();
      });
      acts.appendChild(retryBtn);
      acts.appendChild(delBtn);

      row.appendChild(main);
      row.appendChild(acts);
      list.appendChild(row);
    }
    root.appendChild(list);
  }

  _renderCompareTab(root) {
    const completed = (this._queue.history || []).filter((h) => h.status === 'completed');
    if (completed.length === 0) {
      root.appendChild(el('p', 'fm-w12-rq-empty', { text: t('w12.render.compareEmpty') }));
      return;
    }

    const opts = completed.map((c) => ({
      value: c.id,
      label: `${c.id} · ${this._presetDisplayName(c.presetId)} (${formatBytes(c.byteSize)})`,
    }));

    const controls = el('div', 'fm-w12-rq-compare-controls');
    controls.appendChild(this._makeSelectField('w12-rq-cmp-a', t('w12.render.jobALabel'), opts, this._compareJobIdA, (v) => {
      this._compareJobIdA = v;
      this._compareData = null;
      this._compareError = null;
      this._renderCompareResults();
      this._runCompare();
    }));
    controls.appendChild(this._makeSelectField('w12-rq-cmp-b', t('w12.render.jobBLabel'), opts, this._compareJobIdB, (v) => {
      this._compareJobIdB = v;
      this._compareData = null;
      this._compareError = null;
      this._renderCompareResults();
      this._runCompare();
    }));
    const modeBtn = el('button', 'fm-w12-btn fm-w12-btn-sm', {
      id: 'w12-rq-cmp-mode-btn',
      type: 'button',
      text: this._compareMode === 'wipe' ? t('w12.render.modeSideBySide') : t('w12.render.modeSplitWipe'),
    });
    modeBtn.addEventListener('click', () => {
      this._compareMode = this._compareMode === 'wipe' ? 'side' : 'wipe';
      modeBtn.textContent = this._compareMode === 'wipe' ? t('w12.render.modeSideBySide') : t('w12.render.modeSplitWipe');
      this._renderCompareResults();
    });
    const runBtn = el('button', 'fm-w12-btn fm-w12-btn-primary fm-w12-btn-sm', {
      id: 'w12-rq-cmp-run-btn',
      type: 'button',
      text: t('w12.render.compareBtn'),
    });
    runBtn.addEventListener('click', () => {
      this._compareError = null;
      this._compareData = null;
      this._renderCompareResults();
      this._runCompare();
    });
    controls.appendChild(modeBtn);
    controls.appendChild(runBtn);
    root.appendChild(controls);

    const results = el('div', 'fm-w12-rq-compare-results', { id: 'w12-rq-cmp-results' });
    root.appendChild(results);
    this._renderCompareResults();
    if (!this._compareData && !this._compareLoading && !this._compareError) {
      this._runCompare();
    }
  }

  _renderCompareResults() {
    const results = this._bodyEl?.querySelector('#w12-rq-cmp-results');
    if (!results) return;
    clearEl(results);

    if (this._compareError) {
      results.appendChild(el('div', 'fm-w12-rq-error', { text: this._compareError }));
      return;
    }
    if (!this._compareData) {
      results.appendChild(el('p', 'fm-w12-rq-empty', { text: t('w12.render.loading') }));
      return;
    }

    const cmp = this._compareData;
    const visualA = cmp.jobA.previewKind === 'image' || cmp.jobA.previewKind === 'video';
    const visualB = cmp.jobB.previewKind === 'image' || cmp.jobB.previewKind === 'video';
    const existsA = cmp.jobA.previewExists !== false && Boolean(cmp.jobA.previewUrl);
    const existsB = cmp.jobB.previewExists !== false && Boolean(cmp.jobB.previewUrl);

    if (visualA && visualB) {
      if (this._compareMode === 'wipe' && cmp.jobA.previewKind === 'image' && cmp.jobB.previewKind === 'image' && existsA && existsB) {
        const wipeStage = el('div', 'fm-w12-rq-wipe-stage', { id: 'w12-rq-wipe-stage' });
        wipeStage.style.setProperty('--fm-w12-wipe-pct', `${this._wipePct}%`);
        wipeStage.appendChild(el('img', 'fm-w12-rq-wipe-img', { src: cmp.jobB.previewUrl, alt: cmp.jobB.id }));
        const overlay = el('div', 'fm-w12-rq-wipe-overlay');
        overlay.appendChild(el('img', 'fm-w12-rq-wipe-img', { src: cmp.jobA.previewUrl, alt: cmp.jobA.id }));
        const divider = el('div', 'fm-w12-rq-wipe-line', { 'aria-hidden': 'true' });
        wipeStage.appendChild(overlay);
        wipeStage.appendChild(divider);
        wipeStage.appendChild(el('span', 'fm-w12-rq-wipe-tag is-a', { text: `A: ${cmp.jobA.id}` }));
        wipeStage.appendChild(el('span', 'fm-w12-rq-wipe-tag is-b', { text: `B: ${cmp.jobB.id}` }));
        results.appendChild(wipeStage);

        const sliderLbl = el('label', 'fm-w12-rq-wipe-slider-row', { for: 'w12-rq-wipe-slider' });
        sliderLbl.appendChild(el('span', 'fm-w12-rq-label', { text: t('w12.render.wipeSlider') }));
        const slider = el('input', 'fm-w12-rq-slider', {
          id: 'w12-rq-wipe-slider',
          type: 'range',
          min: '0',
          max: '100',
          value: String(this._wipePct),
        });
        slider.addEventListener('input', () => {
          this._wipePct = Number(slider.value);
          wipeStage.style.setProperty('--fm-w12-wipe-pct', `${this._wipePct}%`);
        });
        sliderLbl.appendChild(slider);
        results.appendChild(sliderLbl);
      } else {
        const side = el('div', 'fm-w12-rq-side-grid');
        for (const [tag, job, exists] of [['A', cmp.jobA, existsA], ['B', cmp.jobB, existsB]]) {
          const pane = el('div', 'fm-w12-rq-side-pane');
          pane.appendChild(el('div', 'fm-w12-mono fm-w12-rq-label', { text: `${tag}: ${job.id} (${this._presetDisplayName(job.presetId)})` }));
          if (!exists) {
            pane.appendChild(el('p', 'fm-w12-rq-warn', { text: t('w12.render.outputMissing') }));
          } else if (job.previewKind === 'video') {
            pane.appendChild(el('video', 'fm-w12-rq-media-preview', { src: job.previewUrl, controls: true, preload: 'metadata' }));
          } else {
            pane.appendChild(el('img', 'fm-w12-rq-media-preview', { src: job.previewUrl, alt: job.id }));
          }
          side.appendChild(pane);
        }
        results.appendChild(side);
      }
    } else if ((visualA && !existsA) || (visualB && !existsB)) {
      const missingTags = [];
      if (visualA && !existsA) missingTags.push(`A: ${cmp.jobA.id}`);
      if (visualB && !existsB) missingTags.push(`B: ${cmp.jobB.id}`);
      results.appendChild(el('p', 'fm-w12-rq-warn', {
        text: `${missingTags.join(' · ')} — ${t('w12.render.outputMissing')}`,
      }));
    }

    // Artifact & Config Diff Table
    const table = el('table', 'fm-w12-rq-diff-table');
    const thead = el('thead');
    const hr = el('tr');
    hr.appendChild(el('th', '', { text: t('w12.render.diffField') }));
    hr.appendChild(el('th', '', { text: `A (${cmp.jobA.id})` }));
    hr.appendChild(el('th', '', { text: `B (${cmp.jobB.id})` }));
    hr.appendChild(el('th', '', { text: t('w12.render.diffDelta') }));
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = el('tbody');
    const art = cmp.artifactDiffs;
    const artRows = [
      {
        label: t('w12.render.diffByteSize'),
        a: formatBytes(art.byteSizeA),
        b: formatBytes(art.byteSizeB),
        delta: art.byteSizeDelta === null ? '—' : `${art.byteSizeDelta >= 0 ? '+' : ''}${art.byteSizeDelta} B`,
        changed: art.byteSizeDelta !== 0,
      },
      {
        label: t('w12.render.diffFrames'),
        a: art.durationFramesA ?? '—',
        b: art.durationFramesB ?? '—',
        delta: art.durationFramesDelta === null ? '—' : `${art.durationFramesDelta >= 0 ? '+' : ''}${art.durationFramesDelta}`,
        changed: art.durationFramesDelta !== 0,
      },
      {
        label: 'SHA-256',
        a: art.sha256A ? art.sha256A.slice(0, 12) : '—',
        b: art.sha256B ? art.sha256B.slice(0, 12) : '—',
        delta: art.sha256Match ? t('w12.render.shaMatch') : t('w12.render.shaDiff'),
        changed: !art.sha256Match,
      },
    ];

    for (const r of artRows) {
      const tr = el('tr', r.changed ? 'is-changed' : '');
      tr.appendChild(el('td', '', { text: r.label }));
      tr.appendChild(el('td', 'fm-w12-mono', { text: String(r.a) }));
      tr.appendChild(el('td', 'fm-w12-mono', { text: String(r.b) }));
      tr.appendChild(el('td', 'fm-w12-mono', { text: String(r.delta) }));
      tbody.appendChild(tr);
    }

    const formatDiffVal = (key, v) => {
      if (v === true) return t('w12.render.valYes');
      if (v === false) return t('w12.render.valNo');
      if (v === 'n/a' || v === null || v === undefined || v === '') return t('w12.render.valNa');
      if (key === 'format') return formatLabel(v);
      if (key === 'scope') return scopeLabel(v);
      if (key === 'presetId') return this._presetDisplayName(v);
      return String(v);
    };
    for (const d of cmp.configDiffs || []) {
      const tr = el('tr', d.changed ? 'is-changed' : '');
      tr.appendChild(el('td', '', { text: t(`w12.render.cfg.${d.key}`) }));
      tr.appendChild(el('td', 'fm-w12-mono', { text: formatDiffVal(d.key, d.valA) }));
      tr.appendChild(el('td', 'fm-w12-mono', { text: formatDiffVal(d.key, d.valB) }));
      tr.appendChild(el('td', 'fm-w12-mono', { text: d.changed ? t('w12.render.changed') : t('w12.render.same') }));
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    results.appendChild(table);
  }

  dispose() {
    this.close({ restoreFocus: false, notifyClose: false });
    this._dialog?.remove();
    this._backdrop?.remove();
    this._dialog = null;
    this._backdrop = null;
  }
}

export default RenderQueuePanelController;

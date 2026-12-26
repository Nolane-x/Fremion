/**
 * Fremion Studio — Wave 12 System 7: Sequence & Shot Manager (`W12-M3`, `ADR-057`)
 *
 * Pure browser-safe ESM controller registered in `StudioPanelRegistry` (`stage-overlay` slot).
 * Zero unsafe DOM sinks, zero unseeded RNG, zero wall-clock calls, zero external URLs, strict NFC.
 */

const CHAPTER_COLORS = ['#EAB308', '#60A5FA', '#F87171', '#14B8A6', '#A1A1AA', '#F5F5F7'];
const TRANSITION_TYPES = ['cut', 'fade', 'dipToBlack', 'wipe'];
const SHOT_STATUSES = ['idea', 'draft', 'animating', 'review', 'approved', 'rendered'];
const FPS_OPTIONS = [24, 30, 45, 60];
const TEMPLATE_IDS = ['blank', 'manim_proof', 'calculus_riemann', 'multi_camera', 'mesh_3d'];
const TEMPLATE_LABEL_KEYS = {
  blank: 'home.tplBlank',
  manim_proof: 'home.tplManim',
  calculus_riemann: 'home.tplCalculus',
  multi_camera: 'home.tplMultiCam',
  mesh_3d: 'home.tplMesh3d',
};

function getSvgNs() {
  return document.getElementById('stage-gizmo-overlay')?.namespaceURI
    || document.querySelector('svg')?.namespaceURI
    || '';
}

function nfc(val) {
  if (val === undefined || val === null) return '';
  return String(val).normalize('NFC');
}

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'className') {
      node.className = String(v);
    } else if (k === 'text') {
      node.textContent = nfc(v);
    } else if (k === 'hidden') {
      node.hidden = Boolean(v);
    } else if (k === 'disabled') {
      node.disabled = Boolean(v);
    } else if (k === 'checked') {
      node.checked = Boolean(v);
    } else if (k === 'selected') {
      node.selected = Boolean(v);
    } else if (k === 'value') {
      node.value = String(v);
    } else if (k === 'dataset' && typeof v === 'object') {
      for (const [dk, dv] of Object.entries(v)) {
        if (dv !== undefined && dv !== null) node.dataset[dk] = String(dv);
      }
    } else if (k === 'on' && typeof v === 'object') {
      for (const [evName, fn] of Object.entries(v)) {
        if (typeof fn === 'function') node.addEventListener(evName, fn);
      }
    } else {
      node.setAttribute(k, String(v));
    }
  }
  const arr = Array.isArray(children) ? children : [children];
  for (const child of arr) {
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === 'string' || typeof child === 'number') {
      node.appendChild(document.createTextNode(nfc(child)));
    } else {
      node.appendChild(child);
    }
  }
  return node;
}

function svgEl(tag, attrs = {}, children = []) {
  const ns = getSvgNs();
  const node = ns ? document.createElementNS(ns, tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  }
  for (const child of children) {
    if (child) node.appendChild(child);
  }
  return node;
}

function clearEl(node) {
  if (!node) return;
  while (node.firstChild) node.removeChild(node.firstChild);
}

function colorToTokenKey(hex) {
  const map = {
    '#EAB308': 'amber',
    '#60A5FA': 'blue',
    '#F87171': 'red',
    '#14B8A6': 'teal',
    '#A1A1AA': 'muted',
    '#F5F5F7': 'ink',
  };
  return map[String(hex || '').toUpperCase()] || 'muted';
}

function clientSlugify(raw) {
  return nfc(raw)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

function trapTabKey(ev, container) {
  if (ev.key !== 'Tab' || !container) return;
  const focusables = [...container.querySelectorAll(
    'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
  )].filter((n) => !n.hidden && n.offsetParent !== null);
  if (focusables.length === 0) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (ev.shiftKey) {
    if (document.activeElement === first || !container.contains(document.activeElement)) {
      ev.preventDefault();
      last.focus();
    }
  } else if (document.activeElement === last || !container.contains(document.activeElement)) {
    ev.preventDefault();
    first.focus();
  }
}

function buildShotPoster(shot, isActive = false) {
  const accent = isActive ? '#EAB308' : (shot.status === 'approved' || shot.status === 'rendered' ? '#14B8A6' : '#60A5FA');
  const svg = svgEl('svg', {
    class: 'fm-seq-thumb-svg',
    viewBox: '0 0 128 72',
    width: '128',
    height: '72',
    'aria-hidden': 'true',
  }, [
    svgEl('rect', { x: '0', y: '0', width: '128', height: '72', fill: '#0A0A0E' }),
    svgEl('line', { x1: '0', y1: '58', x2: '128', y2: '58', stroke: '#242429', 'stroke-width': '1' }),
    svgEl('rect', { x: '10', y: '10', width: '108', height: '42', fill: 'none', stroke: '#242429', 'stroke-width': '1', 'stroke-dasharray': '3 3' }),
    svgEl('rect', { x: '10', y: '56', width: String(Math.max(12, Math.min(108, Math.round((shot.order + 1) * 26 % 96 + 12)))), height: '3', fill: accent }),
    svgEl('circle', { cx: '26', cy: '31', r: '6', fill: 'none', stroke: accent, 'stroke-width': '1.5' }),
    svgEl('line', { x1: '40', y1: '27', x2: '102', y2: '27', stroke: '#F5F5F7', 'stroke-width': '2', opacity: '0.7' }),
    svgEl('line', { x1: '40', y1: '35', x2: '82', y2: '35', stroke: '#8F8F98', 'stroke-width': '1.5' }),
  ]);
  return svg;
}

export class SequencePanelController {
  constructor({
    rootEl,
    panelRegistry = null,
    t = (k) => k,
    buildHeaders = () => ({ 'Content-Type': 'application/json' }),
    onOpenShotInStage = async () => {},
    onPreviewSequence = async () => {},
    onStatus = () => {},
    onSequenceChanged = () => {},
    onClose = () => {},
  } = {}) {
    this.rootEl = rootEl;
    this.panelRegistry = panelRegistry;
    this.t = t;
    this.buildHeaders = buildHeaders;
    this.onOpenShotInStage = onOpenShotInStage;
    this.onPreviewSequence = onPreviewSequence;
    this.onStatus = onStatus;
    this.onSequenceChanged = onSequenceChanged;
    this.onClose = onClose;

    this.isOpen = false;
    this.isModalOpen = false;
    this.presentation = 'modal';
    this.projectId = null;
    this.sequence = null;
    this.audit = null;
    this.auditExpanded = false;
    this.selectedIds = new Set();
    this.activeShotId = null;
    this.dragShotId = null;
    this.loading = false;
    this.errorMsg = null;
    this.modalEl = null;
    this._pendingRefresh = false;
    this._refreshSeq = 0;
    this._returnFocusEl = null;
    this._modalReturnFocusEl = null;
    this._boundKeyDown = (ev) => this._handleGlobalKeyDown(ev);

    if (this.rootEl && this.panelRegistry && !this.panelRegistry.get('sequence-manager')) {
      this.panelRegistry.register({
        id: 'sequence-manager',
        slot: 'stage-overlay',
        labelKey: 'seq.title',
        order: 40,
        element: this.rootEl,
      });
    }
  }

  async _api(url, { method = 'GET', body = undefined } = {}) {
    const headers = this.buildHeaders();
    const opts = { method, headers };
    if (body !== undefined) opts.body = JSON.stringify(body);
    const res = await fetch(url, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(nfc(data?.error || `HTTP ${res.status}`));
    }
    return data;
  }

  get isOverlayModalOpen() {
    return Boolean(this.isOpen && this.presentation === 'modal');
  }

  get isWorkspaceActive() {
    return Boolean(this.isOpen && this.presentation === 'workspace');
  }

  getRestoreFocusTarget() {
    return this._returnFocusEl;
  }

  setRestoreFocusTarget(el) {
    this._returnFocusEl = el || null;
  }

  _syncRootPresentation() {
    if (!this.rootEl) return;
    if (this.presentation === 'workspace') {
      this.rootEl.dataset.presentation = 'workspace';
      this.rootEl.setAttribute('role', 'tabpanel');
      this.rootEl.setAttribute('aria-labelledby', 'mode-sequence-btn');
      this.rootEl.removeAttribute('aria-modal');
    } else {
      this.rootEl.dataset.presentation = 'modal';
      this.rootEl.setAttribute('role', 'dialog');
      this.rootEl.setAttribute('aria-modal', 'true');
      this.rootEl.removeAttribute('aria-labelledby');
    }
  }

  async open({ projectId = null, restoreFocusEl = null, presentation = 'modal' } = {}) {
    this._returnFocusEl = restoreFocusEl || document.activeElement;
    this.projectId = projectId ? nfc(projectId) : null;
    this.presentation = presentation === 'workspace' ? 'workspace' : 'modal';
    this.isOpen = true;
    this.errorMsg = null;
    this.selectedIds.clear();
    this._syncRootPresentation();
    if (this.rootEl) this.rootEl.hidden = false;
    document.addEventListener('keydown', this._boundKeyDown, true);
    this.render();
    await this.refresh();
    if (this.isOpen && !this.isModalOpen && this.presentation === 'modal') {
      const closeBtn = this.rootEl?.querySelector('.fm-seq-close-btn');
      closeBtn?.focus();
    }
  }

  close({ restoreFocus = true, notifyClose = true } = {}) {
    const wasOpen = this.isOpen;
    this._closeModal({ restoreFocus: false });
    this._refreshSeq += 1;
    this.isOpen = false;
    this.presentation = 'modal';
    this._syncRootPresentation();
    document.removeEventListener('keydown', this._boundKeyDown, true);
    if (this.rootEl) {
      this.rootEl.hidden = true;
      clearEl(this.rootEl);
    }
    const target = this._returnFocusEl;
    this._returnFocusEl = null;
    if (restoreFocus && target && typeof target.focus === 'function' && target.isConnected) {
      try { target.focus(); } catch { /* ignore */ }
    }
    if (wasOpen && notifyClose) {
      this.onClose?.();
    }
  }

  _handleGlobalKeyDown(ev) {
    if (!this.isOpen) return;
    if (ev.isComposing || ev.keyCode === 229) return;
    if (this.isModalOpen && this.modalEl) {
      if (ev.key === 'Tab') {
        trapTabKey(ev, this.modalEl);
        return;
      }
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        this._closeModal({ restoreFocus: true });
      }
      return;
    }
    if (this.presentation !== 'modal') return;
    if (ev.key === 'Tab') {
      trapTabKey(ev, this.rootEl);
      return;
    }
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      this.close({ restoreFocus: true });
    }
  }

  async refresh() {
    this._pendingRefresh = false;
    const seq = ++this._refreshSeq;
    this.loading = true;
    this.errorMsg = null;
    this.render();
    try {
      const seqUrl = this.projectId
        ? `/api/projects/${encodeURIComponent(this.projectId)}/sequence`
        : '/api/sequence/active';
      const data = await this._api(seqUrl);
      if (seq !== this._refreshSeq || !this.isOpen) return;
      this.sequence = data.sequence || data;
      if (!this.projectId && this.sequence?.projectId) {
        this.projectId = this.sequence.projectId;
      }
      if (this.sequence?.projectId && !this.sequence.readOnly) {
        const auditData = await this._api(`/api/projects/${encodeURIComponent(this.sequence.projectId)}/sequence/continuity`);
        if (seq !== this._refreshSeq || !this.isOpen) return;
        this.audit = auditData;
      } else {
        this.audit = null;
      }
      const validIds = new Set((this.sequence?.shots || []).map((s) => s.id));
      for (const sid of [...this.selectedIds]) {
        if (!validIds.has(sid)) this.selectedIds.delete(sid);
      }
      if (this.activeShotId && !validIds.has(this.activeShotId)) {
        this.activeShotId = null;
      }
      this.onSequenceChanged(this.sequence);
    } catch (err) {
      if (seq !== this._refreshSeq || !this.isOpen) return;
      this.errorMsg = nfc(err?.message || 'Failed to load sequence');
      this.onStatus(this.errorMsg, true);
    } finally {
      if (seq === this._refreshSeq) {
        this.loading = false;
        this.render();
      }
    }
  }

  refreshLanguage() {
    if (this.isOpen) this.render();
  }

  handleServerUpdate(info = {}) {
    if (!this.isOpen) return;
    if (!this.projectId || !info.projectId || info.projectId === this.projectId) {
      if (this.isModalOpen) {
        this._pendingRefresh = true;
        return;
      }
      this.refresh().catch(() => {});
    }
  }

  dispose() {
    this.close({ restoreFocus: false, notifyClose: false });
    this.panelRegistry?.unregister('sequence-manager');
  }

  // ===== Rendering =====

  render({ focusCheckId = null } = {}) {
    if (!this.rootEl || !this.isOpen) return;
    const prevCheckId = focusCheckId || document.activeElement?.dataset?.shotCheck || null;
    const prevModalFocus = (this.isModalOpen && this.modalEl && this.modalEl.contains(document.activeElement))
      ? document.activeElement
      : null;
    clearEl(this.rootEl);

    const shell = el('div', { className: 'fm-seq-shell', dataset: { projectId: this.projectId || '' } });
    shell.appendChild(this._buildHeader());

    if (this.sequence?.readOnly) {
      shell.appendChild(el('div', { className: 'fm-seq-readonly-bar', text: this.t('seq.readonlyNotice') }));
    }

    if (this.errorMsg) {
      shell.appendChild(el('div', { className: 'fm-seq-error-bar', role: 'alert', text: this.errorMsg }));
    }

    if (this.audit) {
      shell.appendChild(this._buildContinuityBar());
    }

    if (this.selectedIds.size > 0 && !this.sequence?.readOnly) {
      shell.appendChild(this._buildBatchBar());
    }

    const body = el('div', { className: 'fm-seq-body' });
    if (this.loading && !this.sequence) {
      body.appendChild(el('div', { className: 'fm-seq-empty', text: this.t('seq.loading') }));
    } else if (this.sequence) {
      const unassigned = this.sequence.unassignedScenes || [];
      if (unassigned.length > 0) {
        body.appendChild(el('div', {
          className: 'fm-seq-orphan-bar',
          text: this.t('seq.orphanNotice', { list: unassigned.join(', ') }),
        }));
      }
      body.appendChild(this._buildGroups());
    }
    shell.appendChild(body);
    this.rootEl.appendChild(shell);

    if (this.isModalOpen && this.modalEl) {
      this.rootEl.appendChild(this.modalEl);
      prevModalFocus?.focus?.();
    } else if (prevCheckId) {
      const restored = [...this.rootEl.querySelectorAll('[data-shot-check]')]
        .find((n) => n.dataset.shotCheck === prevCheckId);
      restored?.focus?.();
    }
  }

  _buildHeader() {
    const plan = this.sequence?.renderPlan;
    const isReadOnly = Boolean(this.sequence?.readOnly);
    const metaText = plan
      ? `${this.t('seq.totalShots', { count: plan.shotCount })} · ${this.t('seq.totalFrames', { frames: plan.totalFrames })} · ${this.t('seq.totalDuration', { sec: plan.totalDurationSec.toFixed(1) })} · ${plan.fps}fps`
      : '';

    const hasShots = (this.sequence?.shots || []).length > 0;
    const allSelected = hasShots && this.sequence.shots.every((s) => this.selectedIds.has(s.id));

    return el('header', { className: 'fm-seq-header' }, [
      el('div', { className: 'fm-seq-header-left' }, [
        el('div', { className: 'fm-seq-kicker', text: this.projectId || 'STANDALONE' }),
        el('h2', { className: 'fm-seq-title', text: this.sequence?.title || this.t('seq.title') }),
        el('div', { className: 'fm-seq-meta', text: metaText || this.t('seq.subtitle') }),
      ]),
      el('div', { className: 'fm-seq-header-actions' }, [
        (!isReadOnly && hasShots) ? el('button', {
          id: 'seq-select-all-btn',
          type: 'button',
          className: 'fm-w12-btn fm-w12-btn-sm',
          'aria-pressed': String(allSelected),
          text: allSelected ? this.t('seq.batchClear') : this.t('seq.selectAll'),
          on: {
            click: () => {
              if (allSelected) {
                this.selectedIds.clear();
              } else {
                for (const s of this.sequence.shots) this.selectedIds.add(s.id);
              }
              this.render();
            },
          },
        }) : null,
        !isReadOnly ? el('button', {
          id: 'seq-add-chapter-btn',
          type: 'button',
          className: 'fm-w12-btn fm-w12-btn-sm',
          text: this.t('seq.addChapter'),
          on: { click: (ev) => this._openChapterModal(null, ev.currentTarget) },
        }) : null,
        !isReadOnly ? el('button', {
          id: 'seq-add-shot-btn',
          type: 'button',
          className: 'fm-w12-btn fm-w12-btn-sm fm-w12-btn-primary',
          text: this.t('seq.addShot'),
          on: { click: (ev) => this._openShotModal(null, ev.currentTarget) },
        }) : null,
        el('button', {
          id: 'seq-preview-btn',
          type: 'button',
          className: 'fm-w12-btn fm-w12-btn-sm fm-seq-preview-cta',
          text: this.t('seq.previewSequence'),
          on: {
            click: async () => {
              const seq = this.sequence;
              this.close({ restoreFocus: false, notifyClose: false });
              await this.onPreviewSequence(seq, this.projectId);
            },
          },
        }),
        el('button', {
          id: 'seq-close-btn',
          type: 'button',
          className: 'fm-w12-btn fm-w12-btn-sm fm-seq-close-btn',
          text: this.t('seq.close'),
          on: { click: () => this.close({ restoreFocus: true }) },
        }),
      ]),
    ]);
  }

  _buildContinuityBar() {
    const a = this.audit;
    const toneClass = a.errorCount > 0 ? 'is-error' : (a.warningCount > 0 ? 'is-warn' : 'is-ok');
    const wrap = el('section', {
      className: `fm-seq-continuity ${toneClass}`,
      id: 'seq-continuity-bar',
      'aria-label': this.t('seq.continuityTitle'),
    });
    wrap.appendChild(el('div', { className: 'fm-seq-continuity-head' }, [
      el('div', { className: 'fm-seq-continuity-summary' }, [
        el('span', { className: 'fm-seq-score-badge', id: 'seq-continuity-score', text: this.t('seq.continuityScore', { score: a.score }) }),
        el('span', {
          className: 'fm-seq-continuity-msg',
          text: a.issueCount === 0 ? this.t('seq.continuityOk') : this.t('seq.continuityIssues', { count: a.issueCount }),
        }),
      ]),
      a.issueCount > 0 ? el('button', {
        id: 'seq-continuity-toggle-btn',
        type: 'button',
        className: 'fm-w12-btn fm-w12-btn-xs',
        'aria-expanded': String(this.auditExpanded),
        text: this.t('seq.continuityToggle'),
        on: {
          click: () => {
            this.auditExpanded = !this.auditExpanded;
            this.render();
          },
        },
      }) : null,
    ]));

    if (this.auditExpanded && a.issues?.length > 0) {
      const list = el('div', { className: 'fm-seq-issue-list', id: 'seq-continuity-issues' });
      for (const iss of a.issues) {
        list.appendChild(el('div', { className: `fm-seq-issue-row is-${iss.severity}`, dataset: { issueType: iss.type } }, [
          el('span', { className: 'fm-seq-issue-type', text: iss.type }),
          el('span', { className: 'fm-seq-issue-msg', text: iss.message }),
          iss.shotId ? el('button', {
            type: 'button',
            className: 'fm-w12-btn fm-w12-btn-xs',
            text: this.t('seq.continuityJump'),
            on: { click: () => this._jumpToShot(iss.shotId) },
          }) : null,
        ]));
      }
      wrap.appendChild(list);
    }
    return wrap;
  }

  _buildBatchBar() {
    const statusSel = el('select', { id: 'seq-batch-status', className: 'fm-w12-select' }, [
      el('option', { value: '', text: this.t('seq.batchStatus') }),
      ...SHOT_STATUSES.map((s) => el('option', { value: s, text: this.t(`seq.status.${s}`) })),
    ]);
    const transSel = el('select', { id: 'seq-batch-trans', className: 'fm-w12-select' }, [
      el('option', { value: '', text: this.t('seq.batchTransition') }),
      ...TRANSITION_TYPES.map((tr) => el('option', { value: tr, text: this.t(`seq.trans.${tr}`) })),
    ]);
    const chapSel = el('select', { id: 'seq-batch-chapter', className: 'fm-w12-select' }, [
      el('option', { value: '__KEEP__', text: this.t('seq.batchChapter') }),
      el('option', { value: '', text: this.t('seq.unassignedChapter') }),
      ...(this.sequence?.chapters || []).map((c) => el('option', { value: c.id, text: c.title })),
    ]);
    const tplSel = el('select', { id: 'seq-batch-template', className: 'fm-w12-select' }, [
      el('option', { value: '', text: this.t('seq.batchTemplate') }),
      ...TEMPLATE_IDS.map((tid) => el('option', { value: tid, text: this.t(TEMPLATE_LABEL_KEYS[tid]) })),
    ]);

    return el('div', { className: 'fm-seq-batch-bar', id: 'seq-batch-bar' }, [
      el('span', { className: 'fm-seq-batch-count', text: this.t('seq.batchSelected', { count: this.selectedIds.size }) }),
      statusSel,
      transSel,
      chapSel,
      tplSel,
      el('button', {
        id: 'seq-batch-apply-btn',
        type: 'button',
        className: 'fm-w12-btn fm-w12-btn-sm fm-w12-btn-primary',
        text: this.t('seq.batchApply'),
        on: {
          click: async () => {
            const payload = { shotIds: [...this.selectedIds] };
            if (statusSel.value) payload.status = statusSel.value;
            if (transSel.value) payload.transitionIn = { type: transSel.value, durationFrames: transSel.value === 'cut' ? 0 : 18 };
            if (chapSel.value !== '__KEEP__') payload.chapterId = chapSel.value || null;
            if (tplSel.value) payload.applyTemplate = tplSel.value;
            if (Object.keys(payload).length === 1) return;
            await this._applyBatch(payload);
          },
        },
      }),
      el('button', {
        type: 'button',
        className: 'fm-w12-btn fm-w12-btn-sm',
        text: this.t('seq.batchClear'),
        on: {
          click: () => {
            this.selectedIds.clear();
            this.render();
          },
        },
      }),
    ]);
  }

  _buildGroups() {
    const container = el('div', { className: 'fm-seq-groups', id: 'seq-groups' });
    const chapters = [...(this.sequence?.chapters || [])].sort((a, b) => a.order - b.order);
    const shots = [...(this.sequence?.shots || [])].sort((a, b) => a.order - b.order);
    const isReadOnly = Boolean(this.sequence?.readOnly);

    if (shots.length === 0 && chapters.length === 0) {
      container.appendChild(el('div', { className: 'fm-seq-empty', text: this.t('seq.emptyShots') }));
      return container;
    }

    const planMap = new Map((this.sequence?.renderPlan?.shots || []).map((ps) => [ps.id, ps]));

    for (const ch of chapters) {
      const chShots = shots.filter((s) => s.chapterId === ch.id);
      const colorKey = colorToTokenKey(ch.color);
      const group = el('section', {
        className: `fm-seq-chapter fm-seq-color-${colorKey}`,
        dataset: { chapterId: ch.id, color: ch.color },
      });
      group.appendChild(el('div', { className: 'fm-seq-chapter-head' }, [
        el('button', {
          type: 'button',
          className: 'fm-seq-chapter-toggle',
          'aria-expanded': String(!ch.collapsed),
          'aria-label': this.t(ch.collapsed ? 'seq.chapterExpand' : 'seq.chapterCollapse'),
          title: this.t(ch.collapsed ? 'seq.chapterExpand' : 'seq.chapterCollapse'),
          text: `${ch.collapsed ? '▸' : '▾'} ${ch.title}`,
          on: { click: () => this._toggleChapterCollapse(ch) },
        }),
        el('span', { className: 'fm-seq-chapter-count', text: this.t('seq.totalShots', { count: chShots.length }) }),
        !isReadOnly ? el('div', { className: 'fm-seq-chapter-actions' }, [
          el('button', {
            type: 'button',
            className: 'fm-w12-btn fm-w12-btn-xs',
            text: this.t('seq.chapterRename'),
            on: { click: (ev) => this._openChapterModal(ch, ev.currentTarget) },
          }),
          el('button', {
            type: 'button',
            className: 'fm-w12-btn fm-w12-btn-xs is-danger',
            text: this.t('seq.chapterDelete'),
            on: { click: (ev) => this._openDeleteChapterModal(ch, ev.currentTarget) },
          }),
        ]) : null,
      ]));

      if (!ch.collapsed) {
        const list = el('div', { className: 'fm-seq-shot-list' });
        for (const sh of chShots) {
          list.appendChild(this._buildShotCard(sh, shots, planMap.get(sh.id)));
        }
        group.appendChild(list);
      }
      container.appendChild(group);
    }

    const unassignedShots = shots.filter((s) => !s.chapterId);
    if (unassignedShots.length > 0 || chapters.length === 0) {
      const unGroup = el('section', { className: 'fm-seq-chapter is-unassigned' });
      if (chapters.length > 0) {
        unGroup.appendChild(el('div', { className: 'fm-seq-chapter-head' }, [
          el('span', { className: 'fm-seq-chapter-toggle', text: this.t('seq.unassignedChapter') }),
          el('span', { className: 'fm-seq-chapter-count', text: this.t('seq.totalShots', { count: unassignedShots.length }) }),
        ]));
      }
      const list = el('div', { className: 'fm-seq-shot-list' });
      for (const sh of unassignedShots) {
        list.appendChild(this._buildShotCard(sh, shots, planMap.get(sh.id)));
      }
      unGroup.appendChild(list);
      container.appendChild(unGroup);
    }

    return container;
  }

  _buildShotCard(shot, allShots, planItem) {
    const isReadOnly = Boolean(this.sequence?.readOnly);
    const isActive = this.activeShotId === shot.id;
    const isSelected = this.selectedIds.has(shot.id);
    const globalIdx = allShots.findIndex((s) => s.id === shot.id);
    const trimFrames = Math.max(0, shot.outFrame - shot.inFrame);
    const transLabel = shot.transitionIn?.type && shot.transitionIn.type !== 'cut'
      ? `${this.t(`seq.trans.${shot.transitionIn.type}`)} ${shot.transitionIn.durationFrames}f`
      : this.t('seq.trans.cut');

    const card = el('article', {
      className: `fm-seq-shot-card${isActive ? ' is-active' : ''}${isSelected ? ' is-selected' : ''}`,
      draggable: !isReadOnly ? 'true' : 'false',
      dataset: { shotId: shot.id, status: shot.status, order: String(shot.order) },
      on: {
        dragstart: (ev) => {
          if (isReadOnly) return;
          this.dragShotId = shot.id;
          try { ev.dataTransfer?.setData('text/plain', shot.id); } catch { /* ignore */ }
          card.classList.add('is-dragging');
        },
        dragend: () => {
          this.dragShotId = null;
          card.classList.remove('is-dragging');
        },
        dragover: (ev) => {
          if (!isReadOnly && this.dragShotId && this.dragShotId !== shot.id) {
            ev.preventDefault();
            card.classList.add('is-drag-over');
          }
        },
        dragleave: () => card.classList.remove('is-drag-over'),
        drop: async (ev) => {
          ev.preventDefault();
          card.classList.remove('is-drag-over');
          const fromId = this.dragShotId || ev.dataTransfer?.getData('text/plain');
          this.dragShotId = null;
          if (!isReadOnly && fromId && fromId !== shot.id) {
            await this._reorderByMove(fromId, shot.id);
          }
        },
      },
    });

    card.appendChild(el('div', { className: 'fm-seq-shot-check' }, [
      !isReadOnly ? el('input', {
        type: 'checkbox',
        checked: isSelected,
        'aria-label': this.t('seq.selectShot', { name: shot.title }),
        dataset: { shotCheck: shot.id },
        on: {
          change: (ev) => {
            if (ev.target.checked) this.selectedIds.add(shot.id);
            else this.selectedIds.delete(shot.id);
            this.render({ focusCheckId: shot.id });
          },
        },
      }) : el('span', { className: 'fm-seq-order-num', text: String(globalIdx + 1).padStart(2, '0') }),
    ]));

    card.appendChild(el('div', { className: 'fm-seq-shot-thumb' }, [buildShotPoster(shot, isActive)]));

    const body = el('div', { className: 'fm-seq-shot-body' }, [
      el('div', { className: 'fm-seq-shot-titleline' }, [
        el('span', { className: 'fm-seq-shot-idx', text: `#${String(globalIdx + 1).padStart(2, '0')}` }),
        el('span', { className: 'fm-seq-shot-title', text: shot.title }),
        el('span', { className: `fm-seq-status-pill is-${shot.status}`, text: this.t(`seq.status.${shot.status}`) }),
        shot.templateUsed ? el('span', { className: 'fm-seq-tpl-pill', text: shot.templateUsed }) : null,
      ]),
      el('div', { className: 'fm-seq-shot-meta' }, [
        el('span', { text: shot.sceneRelPath }),
        el('span', { text: `${shot.inFrame}→${shot.outFrame} (${trimFrames}f · ${(trimFrames / shot.fps).toFixed(1)}s · ${shot.fps}fps)` }),
        planItem ? el('span', { text: `G:${planItem.startFrame}–${planItem.endFrame}` }) : null,
        el('span', { text: transLabel }),
      ]),
      (shot.goal || shot.notes) ? el('div', { className: 'fm-seq-shot-notes', text: shot.goal || shot.notes }) : null,
      shot.tags?.length > 0 ? el('div', { className: 'fm-seq-shot-tags' }, shot.tags.map((tg) => el('span', { className: 'fm-seq-tag', text: tg }))) : null,
    ]);
    card.appendChild(body);

    const actions = el('div', { className: 'fm-seq-shot-actions' }, [
      !isReadOnly ? el('button', {
        type: 'button',
        className: 'fm-w12-btn fm-w12-btn-xs',
        disabled: globalIdx <= 0,
        text: '↑',
        title: this.t('seq.moveUp'),
        'aria-label': this.t('seq.moveUp'),
        dataset: { shotUp: shot.id },
        on: { click: () => this._moveShotByOffset(shot.id, -1) },
      }) : null,
      !isReadOnly ? el('button', {
        type: 'button',
        className: 'fm-w12-btn fm-w12-btn-xs',
        disabled: globalIdx >= allShots.length - 1,
        text: '↓',
        title: this.t('seq.moveDown'),
        'aria-label': this.t('seq.moveDown'),
        dataset: { shotDown: shot.id },
        on: { click: () => this._moveShotByOffset(shot.id, 1) },
      }) : null,
      el('button', {
        type: 'button',
        className: 'fm-w12-btn fm-w12-btn-xs fm-w12-btn-primary',
        text: this.t('seq.openInStage'),
        dataset: { shotOpen: shot.id },
        on: {
          click: async () => {
            this.activeShotId = shot.id;
            const projId = this.projectId;
            this.close({ restoreFocus: false, notifyClose: false });
            await this.onOpenShotInStage({ projectId: projId, shot });
          },
        },
      }),
      !isReadOnly ? el('button', {
        type: 'button',
        className: 'fm-w12-btn fm-w12-btn-xs',
        text: this.t('seq.edit'),
        dataset: { shotEdit: shot.id },
        on: { click: (ev) => this._openShotModal(shot, ev.currentTarget) },
      }) : null,
      !isReadOnly ? el('button', {
        type: 'button',
        className: 'fm-w12-btn fm-w12-btn-xs',
        text: this.t('seq.duplicate'),
        dataset: { shotDup: shot.id },
        on: { click: () => this._duplicateShot(shot) },
      }) : null,
      !isReadOnly ? el('button', {
        type: 'button',
        className: 'fm-w12-btn fm-w12-btn-xs is-danger',
        text: this.t('seq.delete'),
        dataset: { shotDelete: shot.id },
        on: { click: (ev) => this._openDeleteShotModal(shot, ev.currentTarget) },
      }) : null,
    ]);
    card.appendChild(actions);

    return card;
  }

  _jumpToShot(shotId) {
    this.activeShotId = shotId;
    const targetShot = (this.sequence?.shots || []).find((s) => s.id === shotId);
    if (targetShot?.chapterId) {
      const ch = (this.sequence?.chapters || []).find((c) => c.id === targetShot.chapterId);
      if (ch?.collapsed) {
        ch.collapsed = false;
        if (!this.sequence?.readOnly && this.projectId) {
          this._api(`/api/projects/${encodeURIComponent(this.projectId)}/sequence/chapters/${encodeURIComponent(ch.id)}`, {
            method: 'PATCH',
            body: { collapsed: false },
          }).catch(() => {});
        }
      }
    }
    this.render();
    const target = this.rootEl?.querySelector(`[data-shot-id="${shotId}"]`);
    if (target) {
      target.scrollIntoView?.({ block: 'center', behavior: 'auto' });
      target.classList.add('is-flash');
      const focusTarget = target.querySelector(`[data-shot-open="${shotId}"]`) || target.querySelector('button');
      focusTarget?.focus?.();
    }
  }

  // ===== Mutations =====

  async _moveShotByOffset(shotId, delta) {
    const ids = [...(this.sequence?.shots || [])].sort((a, b) => a.order - b.order).map((s) => s.id);
    const idx = ids.indexOf(shotId);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= ids.length) return;
    ids.splice(idx, 1);
    ids.splice(nextIdx, 0, shotId);
    await this._reorderShots(ids);
  }

  async _reorderByMove(fromId, toId) {
    const ids = [...(this.sequence?.shots || [])].sort((a, b) => a.order - b.order).map((s) => s.id);
    const fromIdx = ids.indexOf(fromId);
    const toIdx = ids.indexOf(toId);
    if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;
    ids.splice(fromIdx, 1);
    ids.splice(toIdx, 0, fromId);
    await this._reorderShots(ids);
  }

  async _reorderShots(shotIds) {
    try {
      await this._api(`/api/projects/${encodeURIComponent(this.projectId)}/sequence/shots/reorder`, {
        method: 'POST',
        body: { shotIds },
      });
      await this.refresh();
    } catch (err) {
      this.onStatus(err.message, true);
    }
  }

  async _duplicateShot(shot) {
    try {
      await this._api(`/api/projects/${encodeURIComponent(this.projectId)}/sequence/shots/${encodeURIComponent(shot.id)}/duplicate`, {
        method: 'POST',
        body: {},
      });
      await this.refresh();
    } catch (err) {
      this.onStatus(err.message, true);
    }
  }

  async _applyBatch(payload) {
    try {
      const res = await this._api(`/api/projects/${encodeURIComponent(this.projectId)}/sequence/batch`, {
        method: 'POST',
        body: payload,
      });
      this.onStatus(this.t('seq.toastBatch', { count: res.updatedCount || 0 }), false);
      this.selectedIds.clear();
      await this.refresh();
    } catch (err) {
      this.onStatus(err.message, true);
    }
  }

  async _toggleChapterCollapse(ch) {
    try {
      await this._api(`/api/projects/${encodeURIComponent(this.projectId)}/sequence/chapters/${encodeURIComponent(ch.id)}`, {
        method: 'PATCH',
        body: { collapsed: !ch.collapsed },
      });
      await this.refresh();
    } catch (err) {
      this.onStatus(err.message, true);
    }
  }

  // ===== Modals =====

  _openModal(node, restoreEl) {
    this._modalReturnFocusEl = restoreEl || document.activeElement;
    this.modalEl = node;
    this.isModalOpen = true;
    this.render();
    const firstInput = this.modalEl.querySelector('input, select, textarea, button');
    firstInput?.focus();
  }

  _closeModal({ restoreFocus = true } = {}) {
    this.modalEl = null;
    this.isModalOpen = false;
    this.render();
    if (restoreFocus && this._modalReturnFocusEl && typeof this._modalReturnFocusEl.focus === 'function') {
      try { this._modalReturnFocusEl.focus(); } catch { /* ignore */ }
    }
    if (this._pendingRefresh) {
      this._pendingRefresh = false;
      this.refresh().catch(() => {});
    }
  }

  _openChapterModal(existing, restoreEl) {
    const titleInput = el('input', { id: 'seq-ch-title', type: 'text', className: 'fm-w12-input', value: existing?.title || '', required: 'true' });
    const notesInput = el('textarea', { id: 'seq-ch-notes', className: 'fm-w12-textarea', rows: '2' });
    notesInput.value = existing?.notes || '';
    let selectedColor = existing?.color || CHAPTER_COLORS[0];

    const swatchRow = el('div', { className: 'fm-seq-swatch-row', role: 'radiogroup', 'aria-label': this.t('seq.chapterColor') });
    const renderSwatches = (focusIndex = -1) => {
      clearEl(swatchRow);
      CHAPTER_COLORS.forEach((hex, idx) => {
        const key = colorToTokenKey(hex);
        const isChecked = hex.toUpperCase() === selectedColor.toUpperCase();
        const btn = el('button', {
          type: 'button',
          role: 'radio',
          'aria-checked': String(isChecked),
          'aria-label': hex,
          tabindex: isChecked ? '0' : '-1',
          className: `fm-seq-swatch fm-seq-swatch-${key}${isChecked ? ' is-active' : ''}`,
          dataset: { swatchColor: hex },
          on: {
            click: () => {
              selectedColor = hex;
              renderSwatches(idx);
            },
            keydown: (ev) => {
              let nextIdx = -1;
              if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') {
                nextIdx = (idx + 1) % CHAPTER_COLORS.length;
              } else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') {
                nextIdx = (idx - 1 + CHAPTER_COLORS.length) % CHAPTER_COLORS.length;
              } else if (ev.key === 'Home') {
                nextIdx = 0;
              } else if (ev.key === 'End') {
                nextIdx = CHAPTER_COLORS.length - 1;
              }
              if (nextIdx >= 0) {
                ev.preventDefault();
                selectedColor = CHAPTER_COLORS[nextIdx];
                renderSwatches(nextIdx);
              }
            },
          },
        });
        swatchRow.appendChild(btn);
      });
      if (focusIndex >= 0) {
        const btns = swatchRow.querySelectorAll('[role="radio"]');
        btns[focusIndex]?.focus?.();
      }
    };
    renderSwatches();

    const errBox = el('div', { className: 'fm-seq-modal-err', hidden: true });
    const form = el('form', {
      className: 'fm-w12-modal',
      id: 'seq-chapter-modal',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'seq-chapter-modal-title',
      on: {
        submit: async (ev) => {
          ev.preventDefault();
          const title = nfc(titleInput.value).trim();
          if (!title) return;
          try {
            if (existing) {
              await this._api(`/api/projects/${encodeURIComponent(this.projectId)}/sequence/chapters/${encodeURIComponent(existing.id)}`, {
                method: 'PATCH',
                body: { title, color: selectedColor, notes: nfc(notesInput.value) },
              });
            } else {
              await this._api(`/api/projects/${encodeURIComponent(this.projectId)}/sequence/chapters`, {
                method: 'POST',
                body: { title, color: selectedColor, notes: nfc(notesInput.value) },
              });
            }
            this._closeModal({ restoreFocus: true });
            await this.refresh();
          } catch (err) {
            errBox.textContent = err.message;
            errBox.hidden = false;
          }
        },
      },
    }, [
      el('h3', { id: 'seq-chapter-modal-title', className: 'fm-w12-modal-title', text: this.t(existing ? 'seq.chapterEditTitle' : 'seq.chapterAddTitle') }),
      el('label', { className: 'fm-w12-field' }, [el('span', { text: this.t('seq.chapterName') }), titleInput]),
      el('div', { className: 'fm-w12-field' }, [el('span', { text: this.t('seq.chapterColor') }), swatchRow]),
      el('label', { className: 'fm-w12-field' }, [el('span', { text: this.t('seq.chapterNotes') }), notesInput]),
      errBox,
      el('div', { className: 'fm-w12-modal-actions' }, [
        el('button', { type: 'button', className: 'fm-w12-btn fm-w12-btn-sm', text: this.t('seq.cancel'), on: { click: () => this._closeModal({ restoreFocus: true }) } }),
        el('button', { id: 'seq-ch-save-btn', type: 'submit', className: 'fm-w12-btn fm-w12-btn-sm fm-w12-btn-primary', text: this.t('seq.save') }),
      ]),
    ]);

    this._openModal(el('div', { className: 'fm-w12-modal-backdrop' }, [form]), restoreEl);
  }

  _openDeleteChapterModal(ch, restoreEl) {
    const errBox = el('div', { className: 'fm-seq-modal-err', hidden: true });
    const box = el('div', {
      className: 'fm-w12-modal',
      id: 'seq-chapter-delete-modal',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'seq-chapter-delete-modal-title',
    }, [
      el('h3', { id: 'seq-chapter-delete-modal-title', className: 'fm-w12-modal-title', text: this.t('seq.chapterDelete') }),
      el('p', { className: 'fm-seq-modal-copy', text: this.t('seq.chapterDeleteConfirm', { name: ch.title }) }),
      errBox,
      el('div', { className: 'fm-w12-modal-actions' }, [
        el('button', { type: 'button', className: 'fm-w12-btn fm-w12-btn-sm', text: this.t('seq.cancel'), on: { click: () => this._closeModal({ restoreFocus: true }) } }),
        el('button', {
          type: 'button',
          className: 'fm-w12-btn fm-w12-btn-sm fm-w12-btn-danger',
          text: this.t('seq.confirmDelete'),
          on: {
            click: async () => {
              try {
                await this._api(`/api/projects/${encodeURIComponent(this.projectId)}/sequence/chapters/${encodeURIComponent(ch.id)}/delete`, {
                  method: 'POST',
                  body: {},
                });
                this.onStatus(this.t('seq.toastChapterDeleted', { name: ch.title }), false);
                this._closeModal({ restoreFocus: true });
                await this.refresh();
              } catch (err) {
                errBox.textContent = err.message;
                errBox.hidden = false;
              }
            },
          },
        }),
      ]),
    ]);
    this._openModal(el('div', { className: 'fm-w12-modal-backdrop' }, [box]), restoreEl);
  }

  _openShotModal(existing, restoreEl) {
    const isEdit = Boolean(existing);
    let sourceMode = 'existing';
    const titleInput = el('input', { id: 'seq-shot-title', type: 'text', className: 'fm-w12-input', value: existing?.title || '', required: 'true' });
    const discovered = this.sequence?.discoveredScenes || [];
    const sceneInput = el('input', { id: 'seq-shot-scene', type: 'text', className: 'fm-w12-input', value: existing?.sceneRelPath || discovered[0] || 'scene.js' });
    const slugInput = el('input', { id: 'seq-shot-slug', type: 'text', className: 'fm-w12-input', value: '' });
    const tplSel = el('select', { id: 'seq-shot-template', className: 'fm-w12-select' }, TEMPLATE_IDS.map((tid) => el('option', { value: tid, text: this.t(TEMPLATE_LABEL_KEYS[tid]) })));

    const existingRow = el('label', { className: 'fm-w12-field' }, [el('span', { text: this.t('seq.shotScenePath') }), sceneInput]);
    const scaffoldWrap = el('div', { className: 'fm-seq-scaffold-wrap', hidden: true }, [
      el('label', { className: 'fm-w12-field' }, [el('span', { text: this.t('seq.shotSlug') }), slugInput]),
      el('label', { className: 'fm-w12-field' }, [el('span', { text: this.t('seq.shotTemplate') }), tplSel]),
    ]);

    let srcToggle = null;
    if (!isEdit) {
      const btnExisting = el('button', { type: 'button', className: 'fm-w12-btn fm-w12-btn-xs is-active', text: this.t('seq.shotSourceExisting') });
      const btnScaffold = el('button', { type: 'button', className: 'fm-w12-btn fm-w12-btn-xs', text: this.t('seq.shotSourceScaffold') });
      btnExisting.addEventListener('click', () => {
        sourceMode = 'existing';
        btnExisting.classList.add('is-active');
        btnScaffold.classList.remove('is-active');
        existingRow.hidden = false;
        scaffoldWrap.hidden = true;
      });
      btnScaffold.addEventListener('click', () => {
        sourceMode = 'scaffold';
        btnScaffold.classList.add('is-active');
        btnExisting.classList.remove('is-active');
        existingRow.hidden = true;
        scaffoldWrap.hidden = false;
        if (!slugInput.value && titleInput.value) slugInput.value = clientSlugify(titleInput.value);
      });
      srcToggle = el('div', { className: 'fm-seq-src-toggle' }, [btnExisting, btnScaffold]);
    }

    const chapterSel = el('select', { id: 'seq-shot-chapter', className: 'fm-w12-select' }, [
      el('option', { value: '', text: this.t('seq.unassignedChapter') }),
      ...(this.sequence?.chapters || []).map((c) => el('option', { value: c.id, text: c.title, selected: existing?.chapterId === c.id })),
    ]);
    const durInput = el('input', { id: 'seq-shot-dur', type: 'number', min: '1', step: '1', className: 'fm-w12-input', value: String(existing?.durationFrames ?? 300) });
    const inInput = el('input', { id: 'seq-shot-in', type: 'number', min: '0', step: '1', className: 'fm-w12-input', value: String(existing?.inFrame ?? 0) });
    const outInput = el('input', { id: 'seq-shot-out', type: 'number', min: '1', step: '1', className: 'fm-w12-input', value: String(existing?.outFrame ?? 300) });
    const selectedFps = Number(existing?.fps ?? this.sequence?.fps ?? 60);
    const fpsChoices = [...FPS_OPTIONS];
    if (Number.isFinite(selectedFps) && selectedFps > 0 && !fpsChoices.includes(selectedFps)) {
      fpsChoices.push(selectedFps);
      fpsChoices.sort((a, b) => a - b);
    }
    const fpsSel = el('select', { id: 'seq-shot-fps', className: 'fm-w12-select' }, fpsChoices.map((f) => el('option', { value: String(f), text: `${f} fps`, selected: selectedFps === f })));
    const transSel = el('select', { id: 'seq-shot-trans', className: 'fm-w12-select' }, TRANSITION_TYPES.map((tr) => el('option', { value: tr, text: this.t(`seq.trans.${tr}`), selected: (existing?.transitionIn?.type ?? 'cut') === tr })));
    const transDurInput = el('input', { id: 'seq-shot-trans-dur', type: 'number', min: '0', step: '1', className: 'fm-w12-input', value: String(existing?.transitionIn?.durationFrames ?? 0) });
    const statusSel = el('select', { id: 'seq-shot-status', className: 'fm-w12-select' }, SHOT_STATUSES.map((st) => el('option', { value: st, text: this.t(`seq.status.${st}`), selected: (existing?.status ?? 'draft') === st })));
    const tagsInput = el('input', { id: 'seq-shot-tags', type: 'text', className: 'fm-w12-input', value: (existing?.tags || []).join(', ') });
    const goalInput = el('input', { id: 'seq-shot-goal', type: 'text', className: 'fm-w12-input', value: existing?.goal || '' });
    const notesInput = el('textarea', { id: 'seq-shot-notes', className: 'fm-w12-textarea', rows: '2' });
    notesInput.value = existing?.notes || '';

    const errBox = el('div', { className: 'fm-seq-modal-err', hidden: true });
    const form = el('form', {
      className: 'fm-w12-modal fm-seq-modal-wide',
      id: 'seq-shot-modal',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'seq-shot-modal-title',
      on: {
        submit: async (ev) => {
          ev.preventDefault();
          const title = nfc(titleInput.value).trim();
          const transType = transSel.value;
          const payload = {
            title,
            chapterId: chapterSel.value || null,
            durationFrames: Number(durInput.value),
            inFrame: Number(inInput.value),
            outFrame: Number(outInput.value),
            fps: Number(fpsSel.value),
            transitionIn: {
              type: transType,
              durationFrames: transType === 'cut' ? 0 : Math.max(0, Number(transDurInput.value) || 0),
            },
            status: statusSel.value,
            tags: tagsInput.value.split(',').map((s) => s.trim()).filter(Boolean),
            goal: nfc(goalInput.value),
            notes: nfc(notesInput.value),
          };
          try {
            if (isEdit) {
              payload.sceneRelPath = nfc(sceneInput.value).trim();
              await this._api(`/api/projects/${encodeURIComponent(this.projectId)}/sequence/shots/${encodeURIComponent(existing.id)}`, {
                method: 'PATCH',
                body: payload,
              });
              this.onStatus(this.t('seq.toastSaved'), false);
            } else {
              if (sourceMode === 'scaffold') {
                payload.scaffoldTemplate = tplSel.value;
                payload.shotSlug = clientSlugify(slugInput.value || title) || 'shot-scene';
              } else {
                payload.sceneRelPath = nfc(sceneInput.value).trim();
              }
              await this._api(`/api/projects/${encodeURIComponent(this.projectId)}/sequence/shots`, {
                method: 'POST',
                body: payload,
              });
              this.onStatus(this.t('seq.toastShotAdded', { name: title }), false);
            }
            this._closeModal({ restoreFocus: true });
            await this.refresh();
          } catch (err) {
            errBox.textContent = err.message;
            errBox.hidden = false;
          }
        },
      },
    }, [
      el('h3', { id: 'seq-shot-modal-title', className: 'fm-w12-modal-title', text: this.t(isEdit ? 'seq.shotEditTitle' : 'seq.shotAddTitle') }),
      srcToggle,
      el('label', { className: 'fm-w12-field' }, [el('span', { text: this.t('seq.shotTitle') }), titleInput]),
      existingRow,
      !isEdit ? scaffoldWrap : null,
      el('div', { className: 'fm-w12-field-row' }, [
        el('label', { className: 'fm-w12-field' }, [el('span', { text: this.t('seq.shotChapter') }), chapterSel]),
        el('label', { className: 'fm-w12-field' }, [el('span', { text: this.t('seq.shotStatus') }), statusSel]),
      ]),
      el('div', { className: 'fm-w12-field-row' }, [
        el('label', { className: 'fm-w12-field' }, [el('span', { text: this.t('seq.shotDuration') }), durInput]),
        el('label', { className: 'fm-w12-field' }, [el('span', { text: this.t('seq.shotFps') }), fpsSel]),
      ]),
      el('div', { className: 'fm-w12-field-row' }, [
        el('label', { className: 'fm-w12-field' }, [el('span', { text: this.t('seq.shotInFrame') }), inInput]),
        el('label', { className: 'fm-w12-field' }, [el('span', { text: this.t('seq.shotOutFrame') }), outInput]),
      ]),
      el('div', { className: 'fm-w12-field-row' }, [
        el('label', { className: 'fm-w12-field' }, [el('span', { text: this.t('seq.shotTransition') }), transSel]),
        el('label', { className: 'fm-w12-field' }, [el('span', { text: this.t('seq.shotTransitionDur') }), transDurInput]),
      ]),
      el('label', { className: 'fm-w12-field' }, [el('span', { text: this.t('seq.shotTags') }), tagsInput]),
      el('label', { className: 'fm-w12-field' }, [el('span', { text: this.t('seq.shotGoal') }), goalInput]),
      el('label', { className: 'fm-w12-field' }, [el('span', { text: this.t('seq.shotNotes') }), notesInput]),
      errBox,
      el('div', { className: 'fm-w12-modal-actions' }, [
        el('button', { type: 'button', className: 'fm-w12-btn fm-w12-btn-sm', text: this.t('seq.cancel'), on: { click: () => this._closeModal({ restoreFocus: true }) } }),
        el('button', { id: 'seq-shot-save-btn', type: 'submit', className: 'fm-w12-btn fm-w12-btn-sm fm-w12-btn-primary', text: this.t(isEdit ? 'seq.save' : 'seq.create') }),
      ]),
    ]);

    this._openModal(el('div', { className: 'fm-w12-modal-backdrop' }, [form]), restoreEl);
  }

  _openDeleteShotModal(shot, restoreEl) {
    const errBox = el('div', { className: 'fm-seq-modal-err', hidden: true });
    const box = el('div', {
      className: 'fm-w12-modal',
      id: 'seq-shot-delete-modal',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'seq-shot-delete-modal-title',
    }, [
      el('h3', { id: 'seq-shot-delete-modal-title', className: 'fm-w12-modal-title', text: this.t('seq.delete') }),
      el('p', { className: 'fm-seq-modal-copy', text: this.t('seq.shotDeleteConfirm', { name: shot.title }) }),
      errBox,
      el('div', { className: 'fm-w12-modal-actions' }, [
        el('button', { type: 'button', className: 'fm-w12-btn fm-w12-btn-sm', text: this.t('seq.cancel'), on: { click: () => this._closeModal({ restoreFocus: true }) } }),
        el('button', {
          id: 'seq-shot-delete-confirm-btn',
          type: 'button',
          className: 'fm-w12-btn fm-w12-btn-sm fm-w12-btn-danger',
          text: this.t('seq.confirmDelete'),
          on: {
            click: async () => {
              try {
                await this._api(`/api/projects/${encodeURIComponent(this.projectId)}/sequence/shots/${encodeURIComponent(shot.id)}/delete`, {
                  method: 'POST',
                  body: {},
                });
                this.onStatus(this.t('seq.toastShotDeleted', { name: shot.title }), false);
                this._closeModal({ restoreFocus: true });
                await this.refresh();
              } catch (err) {
                errBox.textContent = err.message;
                errBox.hidden = false;
              }
            },
          },
        }),
      ]),
    ]);
    this._openModal(el('div', { className: 'fm-w12-modal-backdrop' }, [box]), restoreEl);
  }
}

export default { SequencePanelController };

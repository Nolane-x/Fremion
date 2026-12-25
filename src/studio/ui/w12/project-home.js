/**
 * Fremion Studio — Wave 12 Obsidian Editorial Ledger Project Launcher Home (`W12-M2`, `ADR-056`)
 *
 * Pure browser-safe ESM controller registered in `StudioPanelRegistry` (`workspace-mode` slot).
 * Zero unsafe DOM sinks, zero unseeded RNG, zero wall-clock calls, zero external URLs, strict NFC.
 */

function getSvgNs() {
  return document.getElementById('stage-gizmo-overlay')?.namespaceURI
    || document.querySelector('svg')?.namespaceURI
    || '';
}
const CLIENT_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const WINDOWS_RESERVED_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;
const TEMPLATE_IDS = ['blank', 'manim_proof', 'calculus_riemann', 'multi_camera', 'mesh_3d'];
const TEMPLATE_LABEL_KEYS = {
  blank: 'home.tplBlank',
  manim_proof: 'home.tplManim',
  calculus_riemann: 'home.tplCalculus',
  multi_camera: 'home.tplMultiCam',
  mesh_3d: 'home.tplMesh3d',
};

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
    } else if (k === 'checked') {
      node.checked = Boolean(v);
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
    if (v !== undefined && v !== null) {
      node.setAttribute(k, String(v));
    }
  }
  for (const child of children) {
    if (child) node.appendChild(child);
  }
  return node;
}

function clearEl(node) {
  if (!node) return;
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

function clientSlugify(raw) {
  const s = nfc(raw).trim();
  if (!s) return '';
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function isValidManualSlug(raw) {
  const s = nfc(raw).trim();
  if (!s || s.includes('..') || s.includes('/') || s.includes('\\') || s.includes(':') || s.includes('\0')) {
    return false;
  }
  return CLIENT_SLUG_RE.test(s) && !WINDOWS_RESERVED_RE.test(s);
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

function buildPosterThumbnail(template, isAiFresh = false) {
  const accent = isAiFresh ? '#60A5FA' : '#EAB308';
  const secondary = '#60A5FA';
  const svg = svgEl('svg', {
    viewBox: '0 0 160 90',
    'aria-hidden': 'true',
    preserveAspectRatio: 'xMidYMid slice',
  });
  svg.appendChild(svgEl('rect', { x: 0, y: 0, width: 160, height: 90, fill: '#09090D' }));
  svg.appendChild(svgEl('line', { x1: 14, y1: 76, x2: 146, y2: 76, stroke: '#27272A', 'stroke-width': 1 }));

  if (template === 'manim_proof') {
    svg.appendChild(svgEl('rect', { x: 26, y: 24, width: 34, height: 34, fill: 'none', stroke: accent, 'stroke-width': 1.8 }));
    svg.appendChild(svgEl('line', { x1: 26, y1: 58, x2: 60, y2: 24, stroke: '#A1A1AA', 'stroke-width': 1, 'stroke-dasharray': '3 2' }));
    svg.appendChild(svgEl('line', { x1: 82, y1: 36, x2: 130, y2: 36, stroke: '#F5F5F7', 'stroke-width': 1.8 }));
    svg.appendChild(svgEl('line', { x1: 82, y1: 48, x2: 118, y2: 48, stroke: '#A1A1AA', 'stroke-width': 1.2 }));
  } else if (template === 'calculus_riemann') {
    svg.appendChild(svgEl('line', { x1: 24, y1: 64, x2: 136, y2: 64, stroke: '#52525B', 'stroke-width': 1 }));
    svg.appendChild(svgEl('line', { x1: 30, y1: 18, x2: 30, y2: 66, stroke: '#52525B', 'stroke-width': 1 }));
    const heights = [12, 20, 30, 42];
    heights.forEach((h, i) => {
      svg.appendChild(svgEl('rect', {
        x: 42 + i * 20,
        y: 64 - h,
        width: 17,
        height: h,
        fill: accent,
        'fill-opacity': '0.28',
        stroke: accent,
        'stroke-width': 1,
      }));
    });
    svg.appendChild(svgEl('path', {
      d: 'M 32 62 Q 86 58 134 16',
      fill: 'none',
      stroke: secondary,
      'stroke-width': 1.8,
    }));
  } else if (template === 'multi_camera') {
    svg.appendChild(svgEl('rect', { x: 18, y: 18, width: 58, height: 48, fill: 'none', stroke: '#52525B', 'stroke-width': 1 }));
    svg.appendChild(svgEl('rect', { x: 84, y: 18, width: 58, height: 48, fill: 'none', stroke: accent, 'stroke-width': 1.4 }));
    svg.appendChild(svgEl('circle', { cx: 47, cy: 42, r: 12, fill: 'none', stroke: secondary, 'stroke-width': 1.5 }));
    svg.appendChild(svgEl('rect', { x: 101, y: 30, width: 24, height: 24, fill: 'none', stroke: '#F5F5F7', 'stroke-width': 1.4 }));
  } else if (template === 'mesh_3d') {
    svg.appendChild(svgEl('circle', { cx: 80, cy: 42, r: 22, fill: 'none', stroke: '#F5F5F7', 'stroke-width': 1.3 }));
    svg.appendChild(svgEl('ellipse', { cx: 80, cy: 42, rx: 22, ry: 8, fill: 'none', stroke: accent, 'stroke-width': 1.2 }));
    svg.appendChild(svgEl('ellipse', { cx: 80, cy: 42, rx: 9, ry: 22, fill: 'none', stroke: secondary, 'stroke-width': 1 }));
  } else if (template === 'legacy') {
    svg.appendChild(svgEl('rect', { x: 24, y: 20, width: 112, height: 44, fill: 'none', stroke: '#3F3F46', 'stroke-width': 1, 'stroke-dasharray': '4 3' }));
    svg.appendChild(svgEl('line', { x1: 42, y1: 42, x2: 118, y2: 42, stroke: '#A1A1AA', 'stroke-width': 1.5 }));
    svg.appendChild(svgEl('circle', { cx: 42, cy: 42, r: 3, fill: '#A1A1AA' }));
  } else {
    // blank editorial slate
    svg.appendChild(svgEl('line', { x1: 30, y1: 34, x2: 104, y2: 34, stroke: '#F5F5F7', 'stroke-width': 2.2 }));
    svg.appendChild(svgEl('line', { x1: 30, y1: 46, x2: 80, y2: 46, stroke: accent, 'stroke-width': 1.4 }));
    svg.appendChild(svgEl('rect', { x: 118, y: 28, width: 14, height: 24, fill: 'none', stroke: '#52525B', 'stroke-width': 1 }));
  }
  return svg;
}

export class ProjectHomeController {
  constructor({
    rootEl,
    t,
    buildHeaders,
    onOpenInStage,
    onOpenInBoard,
    onOpenSequence,
    onOpenLegacyScene,
    onBeforeOpen,
    onOpenAbort,
    onStatus,
  } = {}) {
    if (!rootEl) throw new TypeError('ProjectHomeController requires rootEl');
    this.rootEl = rootEl;
    this.t = typeof t === 'function' ? t : (k) => k;
    this.buildHeaders = typeof buildHeaders === 'function' ? buildHeaders : () => ({ 'Content-Type': 'application/json' });
    this.onOpenInStage = typeof onOpenInStage === 'function' ? onOpenInStage : async () => {};
    this.onOpenInBoard = typeof onOpenInBoard === 'function' ? onOpenInBoard : async () => {};
    this.onOpenSequence = typeof onOpenSequence === 'function' ? onOpenSequence : async () => {};
    this.onOpenLegacyScene = typeof onOpenLegacyScene === 'function' ? onOpenLegacyScene : async () => {};
    this.onBeforeOpen = typeof onBeforeOpen === 'function' ? onBeforeOpen : () => {};
    this.onOpenAbort = typeof onOpenAbort === 'function' ? onOpenAbort : () => {};
    this.onStatus = typeof onStatus === 'function' ? onStatus : () => {};

    this.state = {
      loaded: false,
      loading: false,
      projects: [],
      legacyScenes: [],
      templates: [],
      counts: { projects: 0, archived: 0, pinned: 0, healthy: 0, dirty: 0, legacyScenes: 0 },
      filter: 'all', // all | pinned | recent | archived
      sort: 'updated', // updated | name | seq
      viewMode: 'ledger', // ledger | compact
      query: '',
      openMenuId: null,
      aiLive: false,
      freshAiIds: new Set(),
      activeModal: null,
      toast: null,
    };

    this._toastSeq = 0;
    this._toastTimer = null;
    this._lastFocusEl = null;
    this._lastFocusSelector = null;
    this._isComposingSearch = false;
    this._pendingMenuFocusId = null;
    this._keydownHandler = (ev) => this._handleGlobalKeyDown(ev);
    this._docClickHandler = (ev) => this._handleDocClick(ev);
    this._searchEl = null;
    this._shellHost = el('div', { className: 'fm-home-shell-host' });
    this._indexHost = null;
    this._modalBackdrop = null;
    this._toastEl = null;
    this._disposed = false;

    this.rootEl.appendChild(this._shellHost);
    document.addEventListener('keydown', this._keydownHandler);
    document.addEventListener('click', this._docClickHandler);
    this.render();
  }

  get isModalOpen() {
    return Boolean(this.state.activeModal && this._modalBackdrop?.isConnected);
  }

  dispose() {
    this._disposed = true;
    document.removeEventListener('keydown', this._keydownHandler);
    document.removeEventListener('click', this._docClickHandler);
    if (this._toastTimer) {
      clearTimeout(this._toastTimer);
      this._toastTimer = null;
    }
    this._closeModal({ restoreFocus: false });
  }

  async activate() {
    await this.refresh();
  }

  refreshLanguage() {
    if (this._toastEl) {
      this._toastEl.remove();
      this._toastEl = null;
      this.state.toast = null;
    }
    this.render();
  }

  async _api(url, opts = {}) {
    const method = opts.method || 'GET';
    const headers = method === 'GET'
      ? { Accept: 'application/json' }
      : { ...this.buildHeaders({ json: true }) };
    const res = await fetch(url, {
      method,
      cache: 'no-store',
      headers,
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    });
    const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    if (!res.ok || data.ok === false) {
      const err = new Error(nfc(data.error || `Request failed (${res.status})`));
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  _showToast(message, isError = false) {
    this._toastSeq += 1;
    const seq = this._toastSeq;
    this.state.toast = { message: nfc(message), isError, seq };
    this._renderToast();
    if (this._toastTimer) clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => {
      if (this._toastSeq === seq && !this._disposed) {
        this.state.toast = null;
        this._renderToast();
      }
    }, isError ? 5000 : 3200);
    this.onStatus(nfc(message), isError);
  }

  _renderToast() {
    if (this._toastEl) {
      this._toastEl.remove();
      this._toastEl = null;
    }
    if (!this.state.toast) return;
    const node = el('div', {
      id: 'home-toast',
      className: `fm-w12-toast${this.state.toast.isError ? ' is-error' : ''}`,
      role: 'status',
      'aria-live': 'polite',
      text: this.state.toast.message,
    });
    this._toastEl = node;
    this.rootEl.appendChild(node);
  }

  async refresh() {
    if (this._disposed) return;
    this.state.loading = true;
    try {
      const data = await this._api('/api/projects');
      this.state.projects = Array.isArray(data.projects) ? data.projects : [];
      this.state.legacyScenes = Array.isArray(data.legacyScenes) ? data.legacyScenes : [];
      this.state.templates = Array.isArray(data.templates) ? data.templates : [];
      this.state.counts = data.counts || {
        projects: this.state.projects.length,
        archived: this.state.projects.filter((p) => p.archived).length,
        pinned: this.state.projects.filter((p) => p.pinned).length,
        healthy: this.state.projects.filter((p) => p.healthy).length,
        dirty: this.state.projects.filter((p) => p.dirty).length,
        legacyScenes: this.state.legacyScenes.length,
      };
      this.state.loaded = true;
    } catch (err) {
      this._showToast(this.t('home.errPrefix', { error: err?.message || 'load failed' }), true);
    } finally {
      this.state.loading = false;
      this._renderPreservingSearch();
    }
  }

  _syncShellStats() {
    const p = this.rootEl.querySelector('#home-stat-projects');
    const s = this.rootEl.querySelector('#home-stat-scenes');
    const h = this.rootEl.querySelector('#home-stat-healthy');
    if (p) p.textContent = String(this.state.counts.projects ?? 0);
    if (s) s.textContent = String(this.state.counts.legacyScenes ?? 0);
    if (h) h.textContent = String(this.state.counts.healthy ?? 0);
    const aiBadge = this.rootEl.querySelector('#home-ai-status');
    if (aiBadge) {
      const hasAi = this.state.aiLive || this.state.projects.some((proj) => proj.lastAuthor === 'agent');
      aiBadge.classList.toggle('is-live', hasAi);
      const txt = aiBadge.querySelector('span:last-child');
      if (txt) txt.textContent = nfc(this.t(hasAi ? 'home.aiLive' : 'home.aiIdle'));
    }
  }

  _renderPreservingSearch() {
    if (this._disposed) return;
    if (this._searchEl && this._searchEl.isConnected && (document.activeElement === this._searchEl || this._isComposingSearch)) {
      this._syncShellStats();
      this._updateIndexOnly();
      return;
    }
    this.render();
  }

  handleServerUpdate(info = {}) {
    if (this._disposed) return;
    const action = info?.action || '';
    const projectId = nfc(info?.projectId || '');
    const isAgent = info?.lastAuthor === 'agent';

    if (isAgent) {
      this.state.aiLive = true;
      if (projectId) this.state.freshAiIds.add(projectId);
    }

    if (action === 'created' && info.project && typeof info.project === 'object') {
      const existingIdx = this.state.projects.findIndex((p) => p.projectId === info.project.projectId);
      if (existingIdx === -1) {
        this.state.projects = [...this.state.projects, info.project];
      } else {
        this.state.projects[existingIdx] = info.project;
      }
      this._recomputeCounts();
      this._renderPreservingSearch();
      if (isAgent) {
        this._showToast(this.t('home.toastAiCreated', { name: info.project.title || projectId }));
      }
      return;
    }

    // Re-sync cleanly for other mutations
    this.refresh().catch(() => {});
  }

  _recomputeCounts() {
    const projects = this.state.projects;
    this.state.counts = {
      projects: projects.length,
      archived: projects.filter((p) => p.archived).length,
      pinned: projects.filter((p) => p.pinned).length,
      healthy: projects.filter((p) => p.healthy).length,
      dirty: projects.filter((p) => p.dirty).length,
      legacyScenes: this.state.legacyScenes.length,
    };
  }

  _getFilteredProjects() {
    const q = nfc(this.state.query).trim().toLowerCase();
    let list = [...this.state.projects];

    if (this.state.filter === 'pinned') {
      list = list.filter((p) => p.pinned && !p.archived);
    } else if (this.state.filter === 'archived') {
      list = list.filter((p) => p.archived);
    } else if (this.state.filter === 'recent') {
      list = list.filter((p) => !p.archived);
    } else {
      list = list.filter((p) => !p.archived);
    }

    if (q) {
      list = list.filter((p) => {
        const hay = [
          p.title,
          p.projectId,
          p.description,
          p.template,
          ...(Array.isArray(p.tags) ? p.tags : []),
        ].join(' ').toLowerCase();
        return hay.includes(q);
      });
    }

    if (this.state.filter === 'recent') {
      list.sort((a, b) => (b.updatedSeq - a.updatedSeq) || nfc(a.projectId).localeCompare(nfc(b.projectId)));
    } else if (this.state.sort === 'name') {
      list.sort((a, b) => nfc(a.title).localeCompare(nfc(b.title), 'vi'));
    } else if (this.state.sort === 'seq') {
      list.sort((a, b) => (b.seq - a.seq) || nfc(a.projectId).localeCompare(nfc(b.projectId)));
    } else {
      list.sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return (b.updatedSeq - a.updatedSeq) || nfc(a.projectId).localeCompare(nfc(b.projectId));
      });
    }
    return list;
  }

  _getFilteredLegacyScenes() {
    if (this.state.filter === 'archived' || this.state.filter === 'pinned') return [];
    const q = nfc(this.state.query).trim().toLowerCase();
    if (!q) return this.state.legacyScenes;
    return this.state.legacyScenes.filter((s) => (
      `${s.title} ${s.projectId} ${s.sceneRelPath}`.toLowerCase().includes(q)
    ));
  }

  _handleDocClick(ev) {
    if (!this.state.openMenuId) return;
    if (ev.target?.closest?.('.fm-home-row-actions')) return;
    this.state.openMenuId = null;
    this.render();
  }

  _handleGlobalKeyDown(ev) {
    if (this.rootEl.hidden) return;
    const isIme = Boolean(ev.isComposing || ev.keyCode === 229);
    if (this.state.activeModal) {
      if (ev.key === 'Escape' && !isIme) {
        ev.preventDefault();
        this._closeModal();
        return;
      }
      if (!isIme) trapTabKey(ev, this._modalBackdrop);
      return;
    }
    if (ev.key === 'Escape' && !isIme && this.state.openMenuId) {
      ev.preventDefault();
      const restoreId = this.state.openMenuId;
      this.state.openMenuId = null;
      this.render();
      this.rootEl.querySelector(`[data-project-menu-btn="${restoreId}"]`)?.focus();
      return;
    }
    const tag = (ev.target?.tagName || '').toLowerCase();
    const isEditable = tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(ev.target?.isContentEditable);
    if (ev.key === '/' && !isIme && !isEditable && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      ev.preventDefault();
      this._searchEl?.focus();
    }
  }

  _updateIndexOnly() {
    if (!this._indexHost) {
      this.render();
      return;
    }
    const nextIndex = this._buildRightIndex();
    this._indexHost.replaceWith(nextIndex);
    this._indexHost = nextIndex;
  }

  render() {
    if (this._disposed) return;
    const prevScroll = this.rootEl.scrollTop || 0;

    clearEl(this._shellHost);

    const shell = el('div', { className: 'fm-home-shell' });

    // Crash recovery banner for any dirty project
    const dirtyProj = this.state.projects.find((p) => p.dirty);
    if (dirtyProj) {
      shell.appendChild(this._buildRecoveryBanner(dirtyProj));
    }

    // Two-column Obsidian Editorial Ledger (template strip renders inside right index above legacy scenes)
    const grid = el('div', { className: 'fm-home-grid' });
    grid.appendChild(this._buildLeftRail());
    const rightIndex = this._buildRightIndex();
    this._indexHost = rightIndex;
    grid.appendChild(rightIndex);
    shell.appendChild(grid);

    this._shellHost.appendChild(shell);
    this.rootEl.scrollTop = prevScroll;
    if (this._pendingMenuFocusId) {
      const focusMenuId = this._pendingMenuFocusId;
      this._pendingMenuFocusId = null;
      const menu = this.rootEl.querySelector(`[data-project-id="${focusMenuId}"] .fm-home-menu`);
      const firstItem = menu?.querySelector('[role="menuitem"]');
      firstItem?.focus();
    }
  }

  _buildRecoveryBanner(project) {
    const pendingCount = Number.isInteger(project.pendingCount) && project.pendingCount > 0
      ? project.pendingCount
      : Math.max(1, (project.journalSeq || 1) - (project.journalLastSavedSeq || 0));
    return el('section', {
      className: 'fm-home-recovery',
      role: 'alert',
      'data-recovery-project': project.projectId,
    }, [
      el('div', { className: 'fm-home-recovery-copy' }, [
        el('div', {
          className: 'fm-home-recovery-title',
          text: this.t('home.recoveryTitle', { name: project.title || project.projectId }),
        }),
        el('div', {
          className: 'fm-home-recovery-desc',
          text: this.t('home.recoveryDesc', { count: pendingCount }),
        }),
      ]),
      el('div', { className: 'fm-home-recovery-actions' }, [
        el('button', {
          type: 'button',
          className: 'fm-w12-btn fm-w12-btn-sm fm-w12-btn-primary',
          text: this.t('home.recoveryRestore'),
          on: { click: () => this._recoverProject(project) },
        }),
        el('button', {
          type: 'button',
          className: 'fm-w12-btn fm-w12-btn-sm',
          text: this.t('home.recoveryDismiss'),
          on: { click: () => this._dismissRecovery(project) },
        }),
      ]),
    ]);
  }

  _buildLeftRail() {
    const rail = el('aside', { className: 'fm-home-rail' });

    // Masthead
    rail.appendChild(el('div', {}, [
      el('div', { className: 'fm-home-eyebrow', text: this.t('home.eyebrow') }),
      el('h1', { className: 'fm-home-masthead', text: this.t('home.masthead') }),
      el('p', { className: 'fm-home-masthead-sub', text: this.t('home.mastheadSub') }),
    ]));

    // Live AI Co-Op status badge
    const hasAi = this.state.aiLive || this.state.projects.some((p) => p.lastAuthor === 'agent');
    rail.appendChild(el('div', {
      id: 'home-ai-status',
      className: `fm-home-ai-status${hasAi ? ' is-live' : ''}`,
    }, [
      el('span', { className: 'fm-home-ai-dot', 'aria-hidden': 'true' }),
      el('span', { text: this.t(hasAi ? 'home.aiLive' : 'home.aiIdle') }),
    ]));

    // Summary stats
    rail.appendChild(el('div', { className: 'fm-home-stats' }, [
      el('div', { className: 'fm-home-stat' }, [
        el('span', { id: 'home-stat-projects', className: 'fm-home-stat-val', text: String(this.state.counts.projects ?? 0) }),
        el('span', { className: 'fm-home-stat-lbl', text: this.t('home.statProjects') }),
      ]),
      el('div', { className: 'fm-home-stat' }, [
        el('span', { id: 'home-stat-scenes', className: 'fm-home-stat-val', text: String(this.state.counts.legacyScenes ?? 0) }),
        el('span', { className: 'fm-home-stat-lbl', text: this.t('home.statScenes') }),
      ]),
      el('div', { className: 'fm-home-stat' }, [
        el('span', { id: 'home-stat-healthy', className: 'fm-home-stat-val', text: String(this.state.counts.healthy ?? 0) }),
        el('span', { className: 'fm-home-stat-lbl', text: this.t('home.statHealthy') }),
      ]),
    ]));

    // Primary amber CTA
    rail.appendChild(el('button', {
      id: 'home-new-project-btn',
      type: 'button',
      className: 'fm-w12-btn fm-w12-btn-primary fm-home-cta',
      text: this.t('home.newProject'),
      on: { click: (ev) => this._openNewProjectModal('blank', ev.currentTarget) },
    }));

    // Quick search
    const searchInput = el('input', {
      id: 'home-search-input',
      type: 'search',
      className: 'fm-home-search',
      autocomplete: 'off',
      spellcheck: 'false',
      placeholder: this.t('home.searchPlaceholder'),
      'aria-label': this.t('home.searchAria'),
      value: this.state.query,
      on: {
        compositionstart: () => { this._isComposingSearch = true; },
        compositionend: () => {
          this._isComposingSearch = false;
          this.state.query = searchInput.value;
          this._updateIndexOnly();
        },
        input: (ev) => {
          this.state.query = ev.target.value;
          this._updateIndexOnly();
        },
      },
    });
    this._searchEl = searchInput;
    rail.appendChild(searchInput);

    // Filter tabs
    const nonArchivedCount = this.state.projects.filter((p) => !p.archived).length;
    const pinnedCount = this.state.projects.filter((p) => p.pinned && !p.archived).length;
    const archivedCount = this.state.projects.filter((p) => p.archived).length;
    const filterItems = [
      { id: 'all', label: this.t('home.filterAll'), count: nonArchivedCount },
      { id: 'pinned', label: this.t('home.filterPinned'), count: pinnedCount },
      { id: 'recent', label: this.t('home.filterRecent'), count: nonArchivedCount },
      { id: 'archived', label: this.t('home.filterArchived'), count: archivedCount },
    ];
    const filtersWrap = el('nav', { className: 'fm-home-filters', 'aria-label': this.t('home.sectionProjects') });
    for (const f of filterItems) {
      filtersWrap.appendChild(el('button', {
        type: 'button',
        className: `fm-home-filter-btn${this.state.filter === f.id ? ' is-active' : ''}`,
        dataset: { homeFilter: f.id },
        'aria-pressed': String(this.state.filter === f.id),
        on: {
          click: () => {
            this.state.filter = f.id;
            this.render();
          },
        },
      }, [
        el('span', { text: f.label }),
        el('span', { className: 'fm-home-filter-count', text: String(f.count) }),
      ]));
    }
    rail.appendChild(filtersWrap);

    // Sort + Ledger/Compact toggle
    const sortSelect = el('select', {
      id: 'home-sort-select',
      className: 'fm-w12-select',
      'aria-label': this.t('home.sortAria'),
      on: {
        change: (ev) => {
          this.state.sort = ev.target.value;
          this.render();
        },
      },
    }, [
      el('option', { value: 'updated', text: this.t('home.sortUpdated') }),
      el('option', { value: 'name', text: this.t('home.sortName') }),
      el('option', { value: 'seq', text: this.t('home.sortSeq') }),
    ]);
    sortSelect.value = this.state.sort;

    rail.appendChild(el('div', { className: 'fm-home-rail-controls' }, [
      sortSelect,
      el('div', { className: 'fm-home-view-toggle', role: 'group', 'aria-label': this.t('home.viewToggleAria') }, [
        el('button', {
          type: 'button',
          className: `fm-home-view-btn${this.state.viewMode === 'ledger' ? ' is-active' : ''}`,
          'aria-pressed': String(this.state.viewMode === 'ledger'),
          text: this.t('home.viewLedger'),
          on: { click: () => { this.state.viewMode = 'ledger'; this.render(); } },
        }),
        el('button', {
          type: 'button',
          className: `fm-home-view-btn${this.state.viewMode === 'compact' ? ' is-active' : ''}`,
          'aria-pressed': String(this.state.viewMode === 'compact'),
          text: this.t('home.viewCompact'),
          on: { click: () => { this.state.viewMode = 'compact'; this.render(); } },
        }),
      ]),
    ]));

    return rail;
  }

  _buildRightIndex() {
    const col = el('section', { className: 'fm-home-index' });
    const filteredProjects = this._getFilteredProjects();
    const filteredLegacy = this._getFilteredLegacyScenes();

    // Managed Projects Ledger
    col.appendChild(el('div', {}, [
      el('div', { className: 'fm-home-section-head' }, [
        el('span', { className: 'fm-home-section-label', text: this.t('home.sectionProjects') }),
        el('span', { className: 'fm-home-section-meta', text: String(filteredProjects.length) }),
      ]),
      this._buildProjectList(filteredProjects),
    ]));

    // 5-Template strip positioned directly beneath project index (above legacy scenes/)
    col.appendChild(this._buildTemplateStrip());

    // Legacy scenes/* Compatible Discovery Section
    if (filteredLegacy.length > 0) {
      col.appendChild(el('div', {}, [
        el('div', { className: 'fm-home-section-head' }, [
          el('span', { className: 'fm-home-section-label', text: this.t('home.sectionLegacy') }),
          el('span', { className: 'fm-home-section-meta', text: String(filteredLegacy.length) }),
        ]),
        this._buildLegacyList(filteredLegacy),
      ]));
    }

    return col;
  }

  _buildProjectList(items) {
    const list = el('div', {
      id: 'home-project-list',
      className: `fm-home-list${this.state.viewMode === 'compact' ? ' is-compact' : ''}`,
    });

    if (items.length === 0) {
      list.appendChild(el('div', { className: 'fm-home-empty' }, [
        el('p', { className: 'fm-home-empty-title', text: this.t('home.emptyTitle') }),
        el('p', { className: 'fm-home-empty-hint', text: this.t('home.emptyHint') }),
      ]));
      return list;
    }

    for (const proj of items) {
      const isAiFresh = proj.lastAuthor === 'agent' || this.state.freshAiIds.has(proj.projectId);
      const thumb = el('div', { className: 'fm-home-row-thumb' }, [
        buildPosterThumbnail(proj.template, isAiFresh),
      ]);

      const titleLine = el('div', { className: 'fm-home-row-titleline' }, [
        el('span', {
          className: 'fm-home-row-title',
          text: proj.title || proj.projectId,
          tabindex: '0',
          role: 'button',
          on: {
            click: () => this._openProject(proj, 'stage'),
            keydown: (ev) => {
              if (ev.key === 'Enter' || ev.key === ' ') {
                ev.preventDefault();
                this._openProject(proj, 'stage');
              }
            },
          },
        }),
        el('span', { className: 'fm-home-badge fm-home-badge-project', text: this.t('home.badgeProject') }),
        isAiFresh ? el('span', { className: 'fm-home-badge fm-home-badge-ai', text: this.t('home.badgeAi') }) : null,
        proj.dirty ? el('span', { className: 'fm-home-badge fm-home-badge-dirty', text: this.t('home.badgeDirty') }) : null,
        proj.archived ? el('span', { className: 'fm-home-badge', text: this.t('home.badgeArchived') }) : null,
      ]);

      const aspect = proj.settings?.aspect || '16:9';
      const fps = proj.settings?.fps || 60;
      const sceneCount = proj.sceneCount ?? 1;
      const cpCount = proj.checkpointCount ?? 0;
      const metaLine = el('div', { className: 'fm-home-row-meta' }, [
        el('span', { text: `${proj.template || 'blank'} · ${aspect} · ${fps}fps` }),
        el('span', { text: this.t(sceneCount === 1 ? 'home.metaSceneOne' : 'home.metaScenes', { count: sceneCount }) }),
        el('span', { text: this.t(cpCount === 1 ? 'home.metaCheckpointOne' : 'home.metaCheckpoints', { count: cpCount }) }),
        el('span', { text: this.t('home.metaRev', { seq: proj.seq ?? 1 }) }),
        el('span', { className: `fm-home-health ${proj.healthy ? 'is-ok' : 'is-warn'}` }, [
          el('span', { className: 'fm-home-health-dot', 'aria-hidden': 'true' }),
          el('span', { text: this.t(proj.healthy ? 'home.healthy' : 'home.needsCheck') }),
        ]),
      ]);

      const tagsLine = Array.isArray(proj.tags) && proj.tags.length > 0
        ? el('div', { className: 'fm-home-row-tags' }, proj.tags.map((tag) => el('span', { className: 'fm-home-tag', text: tag })))
        : null;

      const menuOpen = this.state.openMenuId === proj.projectId;
      const actions = el('div', { className: 'fm-home-row-actions' }, [
        el('button', {
          type: 'button',
          className: 'fm-w12-btn fm-w12-btn-sm fm-w12-btn-icon',
          title: this.t(proj.pinned ? 'home.unpin' : 'home.pin'),
          'aria-label': this.t(proj.pinned ? 'home.unpin' : 'home.pin'),
          'aria-pressed': String(Boolean(proj.pinned)),
          text: proj.pinned ? '★' : '☆',
          on: { click: () => this._togglePin(proj) },
        }),
        el('button', {
          type: 'button',
          className: 'fm-w12-btn fm-w12-btn-sm',
          text: this.t('home.openStage'),
          on: { click: () => this._openProject(proj, 'stage') },
        }),
        el('button', {
          type: 'button',
          className: 'fm-w12-btn fm-w12-btn-sm',
          text: this.t('home.openBoard'),
          on: { click: () => this._openProject(proj, 'board') },
        }),
        el('button', {
          type: 'button',
          className: 'fm-w12-btn fm-w12-btn-sm',
          dataset: { openSequence: proj.projectId },
          text: this.t('home.openSequence'),
          on: { click: (ev) => this.onOpenSequence(proj.projectId, ev.currentTarget) },
        }),
        el('button', {
          type: 'button',
          className: 'fm-w12-btn fm-w12-btn-sm fm-w12-btn-icon',
          title: this.t('home.moreActions'),
          'aria-label': this.t('home.moreActions'),
          'aria-haspopup': 'menu',
          'aria-expanded': String(menuOpen),
          dataset: { projectMenuBtn: proj.projectId },
          text: '⋯',
          on: {
            click: (ev) => {
              ev.stopPropagation();
              const opening = !menuOpen;
              this.state.openMenuId = opening ? proj.projectId : null;
              this._pendingMenuFocusId = opening ? proj.projectId : null;
              this.render();
            },
          },
        }),
        menuOpen ? this._buildProjectMenu(proj) : null,
      ]);

      list.appendChild(el('article', {
        className: `fm-home-row${isAiFresh ? ' is-ai-fresh' : ''}${proj.archived ? ' is-archived' : ''}`,
        dataset: { projectId: proj.projectId, source: 'project' },
      }, [
        thumb,
        el('div', { className: 'fm-home-row-body' }, [titleLine, metaLine, tagsLine]),
        actions,
      ]));
    }

    return list;
  }

  _buildProjectMenu(proj) {
    const restoreSelector = `[data-project-menu-btn="${proj.projectId}"]`;
    const closeAnd = (fn) => () => {
      this.state.openMenuId = null;
      this.render();
      fn();
    };
    const menu = el('div', {
      className: 'fm-home-menu',
      role: 'menu',
      on: {
        keydown: (ev) => {
          const isIme = Boolean(ev.isComposing || ev.keyCode === 229);
          if (isIme) return;
          const items = [...menu.querySelectorAll('[role="menuitem"]')];
          if (items.length === 0) return;
          const curIdx = items.indexOf(document.activeElement);
          if (ev.key === 'ArrowDown') {
            ev.preventDefault();
            items[(curIdx + 1) % items.length].focus();
          } else if (ev.key === 'ArrowUp') {
            ev.preventDefault();
            items[(curIdx - 1 + items.length) % items.length].focus();
          } else if (ev.key === 'Home') {
            ev.preventDefault();
            items[0].focus();
          } else if (ev.key === 'End') {
            ev.preventDefault();
            items[items.length - 1].focus();
          } else if (ev.key === 'Escape') {
            ev.preventDefault();
            ev.stopPropagation();
            this.state.openMenuId = null;
            this.render();
            this.rootEl.querySelector(restoreSelector)?.focus();
          }
        },
      },
    }, [
      el('button', { type: 'button', className: 'fm-home-menu-item', role: 'menuitem', text: this.t('home.actionHistory'), on: { click: closeAnd(() => this._openHistoryModal(proj, restoreSelector)) } }),
      el('button', { type: 'button', className: 'fm-home-menu-item', role: 'menuitem', text: this.t('home.actionIntegrity'), on: { click: closeAnd(() => this._openIntegrityModal(proj, restoreSelector)) } }),
      el('button', { type: 'button', className: 'fm-home-menu-item', role: 'menuitem', text: this.t('home.actionPackage'), on: { click: closeAnd(() => this._openPackageModal(proj, restoreSelector)) } }),
      el('div', { className: 'fm-home-menu-sep' }),
      el('button', { type: 'button', className: 'fm-home-menu-item', role: 'menuitem', text: this.t('home.actionRename'), on: { click: closeAnd(() => this._openRenameModal(proj, restoreSelector)) } }),
      el('button', { type: 'button', className: 'fm-home-menu-item', role: 'menuitem', text: this.t('home.actionClone'), on: { click: closeAnd(() => this._cloneProject(proj)) } }),
      el('button', { type: 'button', className: 'fm-home-menu-item', role: 'menuitem', text: this.t(proj.archived ? 'home.actionUnarchive' : 'home.actionArchive'), on: { click: closeAnd(() => this._toggleArchive(proj)) } }),
      el('div', { className: 'fm-home-menu-sep' }),
      el('button', { type: 'button', className: 'fm-home-menu-item is-danger', role: 'menuitem', text: this.t('home.actionDelete'), on: { click: closeAnd(() => this._openDeleteModal(proj, restoreSelector)) } }),
    ]);
    return menu;
  }

  _buildLegacyList(items) {
    const list = el('div', {
      id: 'home-legacy-list',
      className: `fm-home-list${this.state.viewMode === 'compact' ? ' is-compact' : ''}`,
    });
    for (const sc of items) {
      list.appendChild(el('article', {
        className: 'fm-home-row',
        dataset: { scenePath: sc.sceneRelPath, source: 'scene' },
      }, [
        el('div', { className: 'fm-home-row-thumb' }, [buildPosterThumbnail('legacy', false)]),
        el('div', { className: 'fm-home-row-body' }, [
          el('div', { className: 'fm-home-row-titleline' }, [
            el('span', {
              className: 'fm-home-row-title',
              text: sc.title || sc.projectId,
              tabindex: '0',
              role: 'button',
              on: {
                click: () => this.onOpenLegacyScene(sc.sceneRelPath),
                keydown: (ev) => {
                  if (ev.key === 'Enter' || ev.key === ' ') {
                    ev.preventDefault();
                    this.onOpenLegacyScene(sc.sceneRelPath);
                  }
                },
              },
            }),
            el('span', { className: 'fm-home-badge', text: this.t('home.badgeLegacy') }),
          ]),
          el('div', { className: 'fm-home-row-meta' }, [
            el('span', { text: sc.sceneRelPath }),
          ]),
        ]),
        el('div', { className: 'fm-home-row-actions' }, [
          el('button', {
            type: 'button',
            className: 'fm-w12-btn fm-w12-btn-sm',
            text: this.t('home.openStage'),
            on: { click: () => this.onOpenLegacyScene(sc.sceneRelPath) },
          }),
          el('button', {
            type: 'button',
            className: 'fm-w12-btn fm-w12-btn-sm',
            text: this.t('home.importProject'),
            on: { click: () => this._importLegacyScene(sc) },
          }),
        ]),
      ]));
    }
    return list;
  }

  _buildTemplateStrip() {
    const section = el('section', { className: 'fm-home-templates' });
    section.appendChild(el('div', { className: 'fm-home-section-head' }, [
      el('span', { className: 'fm-home-section-label', text: this.t('home.sectionTemplates') }),
      el('span', { className: 'fm-home-section-meta', text: '5' }),
    ]));
    const strip = el('div', { className: 'fm-home-template-strip' });
    TEMPLATE_IDS.forEach((tplId, idx) => {
      strip.appendChild(el('button', {
        type: 'button',
        className: 'fm-home-tpl-btn',
        dataset: { homeTemplateId: tplId },
        on: { click: (ev) => this._openNewProjectModal(tplId, ev.currentTarget) },
      }, [
        el('span', { className: 'fm-home-tpl-idx', text: `0${idx + 1}` }),
        el('span', { className: 'fm-home-tpl-name', text: this.t(TEMPLATE_LABEL_KEYS[tplId]) }),
        el('span', { className: 'fm-home-tpl-cta', text: `${this.t('home.templateUse')} →` }),
      ]));
    });
    section.appendChild(strip);
    return section;
  }

  // ===== Actions =====

  async _openProject(proj, mode = 'stage') {
    const targetMode = mode === 'board' ? 'board' : 'stage';
    this.onBeforeOpen(targetMode, proj);
    try {
      const data = await this._api(`/api/projects/${encodeURIComponent(proj.projectId)}/open`, {
        method: 'POST',
        body: {},
      });
      this._showToast(this.t('home.toastOpened', { name: proj.title || proj.projectId }));
      if (targetMode === 'board') {
        await this.onOpenInBoard(data, proj);
      } else {
        await this.onOpenInStage(data, proj);
      }
    } catch (err) {
      this.onOpenAbort(err);
      this._showToast(this.t('home.errPrefix', { error: err?.message }), true);
    }
  }

  async _importLegacyScene(sc) {
    try {
      const slug = clientSlugify(sc.projectId || sc.title) || 'imported-scene';
      const data = await this._api(`/api/projects/${encodeURIComponent(slug)}/import-scene`, {
        method: 'POST',
        body: { scenePath: sc.sceneRelPath, title: sc.title || slug },
      });
      this._showToast(this.t('home.toastImported', { name: data.project?.title || slug }));
      await this.refresh();
    } catch (err) {
      this._showToast(this.t('home.errPrefix', { error: err?.message }), true);
    }
  }

  async _togglePin(proj) {
    try {
      await this._api(`/api/projects/${encodeURIComponent(proj.projectId)}`, {
        method: 'PATCH',
        body: { pinned: !proj.pinned },
      });
      await this.refresh();
    } catch (err) {
      this._showToast(this.t('home.errPrefix', { error: err?.message }), true);
    }
  }

  async _toggleArchive(proj) {
    try {
      await this._api(`/api/projects/${encodeURIComponent(proj.projectId)}/archive`, {
        method: 'POST',
        body: { archived: !proj.archived },
      });
      this._showToast(this.t('home.toastArchived', { name: proj.title || proj.projectId }));
      await this.refresh();
    } catch (err) {
      this._showToast(this.t('home.errPrefix', { error: err?.message }), true);
    }
  }

  async _cloneProject(proj) {
    try {
      const data = await this._api(`/api/projects/${encodeURIComponent(proj.projectId)}/clone`, {
        method: 'POST',
        body: {},
      });
      this._showToast(this.t('home.toastCloned', { name: data.project?.title || data.project?.projectId }));
      await this.refresh();
    } catch (err) {
      this._showToast(this.t('home.errPrefix', { error: err?.message }), true);
    }
  }

  async _recoverProject(proj) {
    try {
      await this._api(`/api/projects/${encodeURIComponent(proj.projectId)}/recovery/restore`, {
        method: 'POST',
        body: {},
      });
      this._showToast(this.t('home.toastRecovered', { name: proj.title || proj.projectId }));
      await this.refresh();
    } catch (err) {
      this._showToast(this.t('home.errPrefix', { error: err?.message }), true);
    }
  }

  async _dismissRecovery(proj) {
    try {
      await this._api(`/api/projects/${encodeURIComponent(proj.projectId)}/recovery/dismiss`, {
        method: 'POST',
        body: {},
      });
      this._showToast(this.t('home.toastDismissed', { name: proj.title || proj.projectId }));
      await this.refresh();
    } catch (err) {
      this._showToast(this.t('home.errPrefix', { error: err?.message }), true);
    }
  }

  // ===== Modals =====

  _openModal({ title, wide = false, body, footer, triggerEl = null, restoreSelector = null, modalId = 'w12-modal' }) {
    const fallbackSel = restoreSelector || this._lastFocusSelector || null;
    this._closeModal({ restoreFocus: false });
    this._lastFocusSelector = fallbackSel;
    this._lastFocusEl = triggerEl || (fallbackSel ? null : (document.activeElement !== document.body ? document.activeElement : null));
    const modal = el('div', {
      id: modalId,
      className: `fm-w12-modal${wide ? ' fm-w12-modal-wide' : ''}`,
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': title,
    }, [
      el('div', { className: 'fm-w12-modal-head' }, [
        el('h2', { className: 'fm-w12-modal-title', text: title }),
        el('button', {
          type: 'button',
          className: 'fm-w12-btn fm-w12-btn-sm fm-w12-btn-icon',
          'aria-label': this.t('home.btnClose'),
          text: '×',
          on: { click: () => this._closeModal() },
        }),
      ]),
      el('div', { className: 'fm-w12-modal-body' }, Array.isArray(body) ? body : [body]),
      footer ? el('div', { className: 'fm-w12-modal-foot' }, Array.isArray(footer) ? footer : [footer]) : null,
    ]);
    const backdrop = el('div', {
      className: 'fm-w12-modal-backdrop',
      on: {
        click: (ev) => {
          if (ev.target === backdrop) this._closeModal();
        },
      },
    }, [modal]);
    this._modalBackdrop = backdrop;
    this.state.activeModal = modalId;
    this.rootEl.appendChild(backdrop);
    const bodyEl = modal.querySelector('.fm-w12-modal-body');
    const firstFocus = bodyEl?.querySelector('input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled])')
      || modal.querySelector('.fm-w12-modal-foot button:not([disabled])')
      || modal.querySelector('button:not([disabled])');
    firstFocus?.focus();
    return modal;
  }

  _closeModal({ restoreFocus = true } = {}) {
    if (this._modalBackdrop) {
      this._modalBackdrop.remove();
      this._modalBackdrop = null;
    }
    this.state.activeModal = null;
    const prevEl = this._lastFocusEl;
    const prevSel = this._lastFocusSelector;
    this._lastFocusEl = null;
    this._lastFocusSelector = null;
    if (!restoreFocus) return;
    if (prevEl && prevEl.isConnected && typeof prevEl.focus === 'function') {
      try { prevEl.focus(); } catch { /* ignore */ }
    } else if (prevSel) {
      const target = this.rootEl.querySelector(prevSel);
      if (target && typeof target.focus === 'function') {
        try { target.focus(); } catch { /* ignore */ }
      }
    }
  }

  _openNewProjectModal(defaultTemplate = 'blank', triggerEl = null) {
    const titleInput = el('input', { id: 'w12-new-title', type: 'text', className: 'fm-w12-input', required: 'true', placeholder: 'Giải tích — Đạo hàm' });
    const slugInput = el('input', { id: 'w12-new-slug', type: 'text', className: 'fm-w12-input fm-w12-mono', placeholder: 'giai-tich-dao-ham' });
    const tplSelect = el('select', { id: 'w12-new-template', className: 'fm-w12-select' }, TEMPLATE_IDS.map((id) => (
      el('option', { value: id, text: this.t(TEMPLATE_LABEL_KEYS[id]) })
    )));
    tplSelect.value = TEMPLATE_IDS.includes(defaultTemplate) ? defaultTemplate : 'blank';
    const aspectSelect = el('select', { id: 'w12-new-aspect', className: 'fm-w12-select' }, [
      el('option', { value: '16:9', text: '16:9 (1920×1080)' }),
      el('option', { value: '9:16', text: '9:16 (1080×1920)' }),
      el('option', { value: '1:1', text: '1:1 (1080×1080)' }),
    ]);
    const fpsSelect = el('select', { id: 'w12-new-fps', className: 'fm-w12-select' }, [
      el('option', { value: '60', text: '60 fps' }),
      el('option', { value: '30', text: '30 fps' }),
    ]);
    const descInput = el('textarea', { id: 'w12-new-desc', className: 'fm-w12-textarea' });
    const tagsInput = el('input', { id: 'w12-new-tags', type: 'text', className: 'fm-w12-input', placeholder: 'math, vi, 60fps' });

    const slugError = el('p', { id: 'w12-new-slug-err', className: 'fm-w12-error', role: 'alert', hidden: true });
    let manualSlug = false;
    slugInput.addEventListener('input', () => {
      manualSlug = Boolean(slugInput.value.trim());
      slugError.hidden = true;
      slugError.textContent = '';
    });
    titleInput.addEventListener('input', () => {
      if (!manualSlug) {
        slugInput.value = clientSlugify(titleInput.value);
        slugError.hidden = true;
        slugError.textContent = '';
      }
    });

    const submitBtn = el('button', {
      id: 'w12-new-submit',
      type: 'button',
      className: 'fm-w12-btn fm-w12-btn-primary',
      text: this.t('home.btnCreate'),
      on: {
        click: async () => {
          const title = nfc(titleInput.value).trim();
          if (!title) {
            titleInput.focus();
            return;
          }
          const rawManualSlug = nfc(slugInput.value).trim();
          let slug;
          if (manualSlug && rawManualSlug) {
            if (!isValidManualSlug(rawManualSlug)) {
              slugError.textContent = nfc(this.t('home.errInvalidSlug'));
              slugError.hidden = false;
              slugInput.focus();
              return;
            }
            slug = rawManualSlug;
          } else {
            slug = clientSlugify(title);
          }
          if (!slug) {
            slugError.textContent = nfc(this.t('home.errInvalidSlug'));
            slugError.hidden = false;
            slugInput.focus();
            return;
          }
          slugError.hidden = true;
          submitBtn.disabled = true;
          try {
            const res = await this._api('/api/projects', {
              method: 'POST',
              body: {
                title,
                slug,
                template: tplSelect.value,
                aspect: aspectSelect.value,
                fps: Number(fpsSelect.value),
                description: descInput.value,
                tags: tagsInput.value.split(',').map((s) => s.trim()).filter(Boolean),
              },
            });
            this._closeModal();
            this._showToast(this.t('home.toastCreated', { name: res.project?.title || slug }));
            await this.refresh();
          } catch (err) {
            this._showToast(this.t('home.errPrefix', { error: err?.message }), true);
            submitBtn.disabled = false;
          }
        },
      },
    });

    this._openModal({
      modalId: 'w12-new-project-modal',
      title: this.t('home.wizardTitle'),
      triggerEl,
      body: [
        el('div', { className: 'fm-w12-field' }, [el('label', { className: 'fm-w12-label', for: 'w12-new-title', text: this.t('home.fieldTitle') }), titleInput]),
        el('div', { className: 'fm-w12-field' }, [el('label', { className: 'fm-w12-label', for: 'w12-new-slug', text: this.t('home.fieldSlug') }), slugInput, slugError]),
        el('div', { className: 'fm-w12-field-row' }, [
          el('div', { className: 'fm-w12-field' }, [el('label', { className: 'fm-w12-label', for: 'w12-new-template', text: this.t('home.fieldTemplate') }), tplSelect]),
          el('div', { className: 'fm-w12-field-row' }, [
            el('div', { className: 'fm-w12-field' }, [el('label', { className: 'fm-w12-label', for: 'w12-new-aspect', text: this.t('home.fieldAspect') }), aspectSelect]),
            el('div', { className: 'fm-w12-field' }, [el('label', { className: 'fm-w12-label', for: 'w12-new-fps', text: this.t('home.fieldFps') }), fpsSelect]),
          ]),
        ]),
        el('div', { className: 'fm-w12-field' }, [el('label', { className: 'fm-w12-label', for: 'w12-new-desc', text: this.t('home.fieldDesc') }), descInput]),
        el('div', { className: 'fm-w12-field' }, [el('label', { className: 'fm-w12-label', for: 'w12-new-tags', text: this.t('home.fieldTags') }), tagsInput]),
      ],
      footer: [
        el('button', { type: 'button', className: 'fm-w12-btn', text: this.t('home.btnCancel'), on: { click: () => this._closeModal() } }),
        submitBtn,
      ],
    });
  }

  async _openHistoryModal(proj, restoreSelector = null) {
    const pid = encodeURIComponent(proj.projectId);
    let checkpoints = [];
    try {
      const data = await this._api(`/api/projects/${pid}/checkpoints`);
      checkpoints = Array.isArray(data.checkpoints) ? data.checkpoints : [];
    } catch (err) {
      this._showToast(this.t('home.errPrefix', { error: err?.message }), true);
      return;
    }

    const bodyContainer = el('div', { className: 'fm-w12-stack' });
    const nameInput = el('input', { id: 'w12-cp-name', type: 'text', className: 'fm-w12-input', placeholder: this.t('home.cpNamePlaceholder') });
    const noteInput = el('input', { id: 'w12-cp-note', type: 'text', className: 'fm-w12-input', placeholder: this.t('home.cpNotePlaceholder') });
    const diffOut = el('div', { id: 'w12-diff-output' });
    const listWrap = el('div', { id: 'w12-cp-list', className: 'fm-w12-stack-sm' });
    const fromSelect = el('select', { id: 'w12-diff-from', className: 'fm-w12-select' });
    const toSelect = el('select', { id: 'w12-diff-to', className: 'fm-w12-select' });

    const renderListAndSelects = () => {
      clearEl(listWrap);
      clearEl(fromSelect);
      clearEl(toSelect);
      toSelect.appendChild(el('option', { value: 'working', text: this.t('home.cpWorking') }));

      if (checkpoints.length === 0) {
        listWrap.appendChild(el('p', { className: 'fm-w12-note', text: this.t('home.cpEmpty') }));
        return;
      }

      for (const cp of checkpoints) {
        fromSelect.appendChild(el('option', { value: cp.id, text: `${cp.name} (#${cp.seq})` }));
        toSelect.appendChild(el('option', { value: cp.id, text: `${cp.name} (#${cp.seq})` }));
        listWrap.appendChild(el('div', { className: 'fm-w12-cp-item', dataset: { checkpointId: cp.id } }, [
          el('div', { className: 'fm-w12-cp-info' }, [
            el('div', { className: 'fm-w12-cp-title' }, [
              el('span', { text: cp.name }),
              cp.isAutoPreRestore ? el('span', { className: 'fm-home-badge fm-home-badge-project', text: this.t('home.cpSafetyBadge') }) : null,
            ]),
            el('div', { className: 'fm-w12-cp-meta', text: `${cp.id} · ${cp.fileCount} files · ${String(cp.digest || '').slice(0, 12)}` }),
            cp.note ? el('div', { className: 'fm-w12-note', text: cp.note }) : null,
          ]),
          el('button', {
            type: 'button',
            className: 'fm-w12-btn fm-w12-btn-sm',
            text: this.t('home.cpRestore'),
            on: {
              click: async () => {
                try {
                  const res = await this._api(`/api/projects/${pid}/checkpoints/restore`, {
                    method: 'POST',
                    body: { checkpointId: cp.id },
                  });
                  this._showToast(this.t('home.toastCpRestored', {
                    name: cp.name,
                    safety: res.safetyCheckpoint?.name || res.safetyCheckpoint?.id || '',
                  }));
                  const refreshed = await this._api(`/api/projects/${pid}/checkpoints`);
                  checkpoints = refreshed.checkpoints || [];
                  renderListAndSelects();
                  await this.refresh();
                } catch (err) {
                  this._showToast(this.t('home.errPrefix', { error: err?.message }), true);
                }
              },
            },
          }),
        ]));
      }
      if (checkpoints.length > 0) {
        fromSelect.value = checkpoints[checkpoints.length - 1].id;
      }
    };

    const runDiff = async () => {
      if (!fromSelect.value) return;
      clearEl(diffOut);
      try {
        const qs = new URLSearchParams({ from: fromSelect.value, to: toSelect.value || 'working' });
        const diff = await this._api(`/api/projects/${pid}/checkpoints/diff?${qs.toString()}`);
        if (!diff.hasChanges) {
          diffOut.appendChild(el('p', { className: 'fm-w12-note', text: this.t('home.cpNoChanges') }));
          return;
        }
        const table = el('table', { className: 'fm-w12-table' }, [
          el('thead', {}, [el('tr', {}, [
            el('th', { text: this.t('home.cpOpCol') }),
            el('th', { text: this.t('home.cpFieldCol') }),
            el('th', { text: this.t('home.cpDetailCol') }),
          ])]),
        ]);
        const tbody = el('tbody');
        for (const f of diff.fieldDiffs || []) {
          const cls = f.op === 'add' ? 'is-add' : (f.op === 'remove' ? 'is-remove' : 'is-change');
          const sym = f.op === 'add' ? '+' : (f.op === 'remove' ? '-' : '~');
          tbody.appendChild(el('tr', {}, [
            el('td', { className: `fm-w12-diff-op ${cls}`, text: sym }),
            el('td', { className: 'fm-w12-mono', text: `manifest.${f.field}` }),
            el('td', { className: 'fm-w12-mono', text: `${JSON.stringify(f.before)} → ${JSON.stringify(f.after)}` }),
          ]));
        }
        for (const a of diff.added || []) {
          tbody.appendChild(el('tr', {}, [
            el('td', { className: 'fm-w12-diff-op is-add', text: '+' }),
            el('td', { className: 'fm-w12-mono', text: a.path }),
            el('td', { className: 'fm-w12-mono', text: `${a.bytes} B` }),
          ]));
        }
        for (const r of diff.removed || []) {
          tbody.appendChild(el('tr', {}, [
            el('td', { className: 'fm-w12-diff-op is-remove', text: '-' }),
            el('td', { className: 'fm-w12-mono', text: r.path }),
            el('td', { className: 'fm-w12-mono', text: `${r.bytes} B` }),
          ]));
        }
        for (const m of diff.modified || []) {
          tbody.appendChild(el('tr', {}, [
            el('td', { className: 'fm-w12-diff-op is-change', text: '~' }),
            el('td', { className: 'fm-w12-mono', text: m.path }),
            el('td', { className: 'fm-w12-mono', text: `+${m.addedLines} / -${m.removedLines} lines` }),
          ]));
        }
        table.appendChild(tbody);
        diffOut.appendChild(table);
      } catch (err) {
        diffOut.appendChild(el('p', { className: 'fm-w12-note', text: this.t('home.errPrefix', { error: err?.message }) }));
      }
    };

    const createBtn = el('button', {
      id: 'w12-cp-create-btn',
      type: 'button',
      className: 'fm-w12-btn fm-w12-btn-primary',
      text: this.t('home.cpCreate'),
      on: {
        click: async () => {
          try {
            const res = await this._api(`/api/projects/${pid}/checkpoints`, {
              method: 'POST',
              body: { name: nameInput.value || undefined, note: noteInput.value || '' },
            });
            nameInput.value = '';
            noteInput.value = '';
            this._showToast(this.t('home.toastCpCreated', { name: res.checkpoint?.name || res.checkpoint?.id }));
            const refreshed = await this._api(`/api/projects/${pid}/checkpoints`);
            checkpoints = refreshed.checkpoints || [];
            renderListAndSelects();
            await this.refresh();
          } catch (err) {
            this._showToast(this.t('home.errPrefix', { error: err?.message }), true);
          }
        },
      },
    });

    renderListAndSelects();

    bodyContainer.appendChild(el('div', { className: 'fm-w12-field-row' }, [nameInput, noteInput]));
    bodyContainer.appendChild(el('div', { className: 'fm-w12-row-between' }, [
      el('p', { className: 'fm-w12-note', text: this.t('home.cpRestoreNote') }),
      createBtn,
    ]));
    bodyContainer.appendChild(el('div', { className: 'fm-home-section-label', text: this.t('home.cpListTitle') }));
    bodyContainer.appendChild(listWrap);
    bodyContainer.appendChild(el('div', { className: 'fm-home-section-label', text: this.t('home.cpDiffTitle') }));
    bodyContainer.appendChild(el('div', { className: 'fm-w12-relink-form' }, [
      fromSelect,
      toSelect,
      el('button', { id: 'w12-diff-run-btn', type: 'button', className: 'fm-w12-btn fm-w12-btn-sm', text: this.t('home.cpRunDiff'), on: { click: runDiff } }),
    ]));
    bodyContainer.appendChild(diffOut);

    this._openModal({
      modalId: 'w12-history-modal',
      wide: true,
      title: `${this.t('home.historyTitle')} — ${proj.title || proj.projectId}`,
      restoreSelector,
      body: bodyContainer,
      footer: el('button', { type: 'button', className: 'fm-w12-btn', text: this.t('home.btnClose'), on: { click: () => this._closeModal() } }),
    });

    if (checkpoints.length > 0) {
      await runDiff();
    }
  }

  async _openIntegrityModal(proj, restoreSelector = null) {
    const pid = encodeURIComponent(proj.projectId);
    const body = el('div', { className: 'fm-w12-stack-md' });

    const renderReport = (report) => {
      clearEl(body);
      body.appendChild(el('div', { className: 'fm-home-stats' }, [
        el('div', { className: 'fm-home-stat' }, [
          el('span', { className: 'fm-home-stat-val', text: `${report.score}/100` }),
          el('span', { className: 'fm-home-stat-lbl', text: this.t('home.integrityScore') }),
        ]),
        el('div', { className: 'fm-home-stat' }, [
          el('span', { className: 'fm-home-stat-val', text: String(report.missingAssets?.length || 0) }),
          el('span', { className: 'fm-home-stat-lbl', text: this.t('home.integrityMissingAssets') }),
        ]),
        el('div', { className: 'fm-home-stat' }, [
          el('span', { className: 'fm-home-stat-val', text: String(report.invalidJson?.length || 0) }),
          el('span', { className: 'fm-home-stat-lbl', text: this.t('home.integrityInvalidJson') }),
        ]),
      ]));

      body.appendChild(el('p', { className: 'fm-w12-note', text: this.t('home.integrityChecked', { count: report.checkedFiles || 0 }) }));
      if (report.healthy && (report.unusedFiles?.length || 0) === 0) {
        body.appendChild(el('p', { className: 'fm-w12-note fm-w12-note-ok', text: this.t('home.integrityHealthy') }));
      }

      for (const ma of report.missingAssets || []) {
        const targetInput = el('input', { type: 'text', className: 'fm-w12-input fm-w12-mono', placeholder: this.t('home.relinkTargetPlaceholder') });
        body.appendChild(el('div', { className: 'fm-w12-issue-item' }, [
          el('div', { className: 'fm-w12-mono', text: `${ma.sourceFile} → ${ma.ref}` }),
          el('div', { className: 'fm-w12-relink-form' }, [
            targetInput,
            el('button', {
              type: 'button',
              className: 'fm-w12-btn fm-w12-btn-sm fm-w12-btn-primary',
              text: this.t('home.relinkBtn'),
              on: {
                click: async () => {
                  try {
                    const res = await this._api(`/api/projects/${pid}/relink`, {
                      method: 'POST',
                      body: { brokenRef: ma.ref, newTarget: targetInput.value, sourceFile: ma.sourceFile },
                    });
                    this._showToast(this.t('home.toastRelinked', { count: res.replacedCount || 1 }));
                    renderReport(res.integrity);
                    await this.refresh();
                  } catch (err) {
                    this._showToast(this.t('home.errPrefix', { error: err?.message }), true);
                  }
                },
              },
            }),
          ]),
        ]));
      }

      for (const mf of report.missingFiles || []) {
        body.appendChild(el('div', { className: 'fm-w12-issue-item' }, [
          el('span', { className: 'fm-w12-mono', text: `${this.t('home.integrityMissingFiles')}: ${mf}` }),
        ]));
      }

      for (const ij of report.invalidJson || []) {
        body.appendChild(el('div', { className: 'fm-w12-issue-item' }, [
          el('span', { className: 'fm-w12-mono', text: `${this.t('home.integrityInvalidJson')}: ${ij.path} — ${ij.error}` }),
        ]));
      }

      if (Array.isArray(report.unusedFiles) && report.unusedFiles.length > 0) {
        body.appendChild(el('div', { className: 'fm-w12-note', text: `${this.t('home.integrityUnused')}: ${report.unusedFiles.join(', ')}` }));
      }
    };

    try {
      const report = await this._api(`/api/projects/${pid}/integrity`);
      renderReport(report);
    } catch (err) {
      this._showToast(this.t('home.errPrefix', { error: err?.message }), true);
      return;
    }

    this._openModal({
      modalId: 'w12-integrity-modal',
      wide: true,
      title: `${this.t('home.integrityTitle')} — ${proj.title || proj.projectId}`,
      restoreSelector,
      body,
      footer: el('button', { type: 'button', className: 'fm-w12-btn', text: this.t('home.btnClose'), on: { click: () => this._closeModal() } }),
    });
  }

  async _openPackageModal(proj, restoreSelector = null) {
    const pid = encodeURIComponent(proj.projectId);
    let preflight;
    try {
      preflight = await this._api(`/api/projects/${pid}/package`, {
        method: 'POST',
        body: { dryRun: true },
      });
    } catch (err) {
      this._showToast(this.t('home.errPrefix', { error: err?.message }), true);
      return;
    }

    const integrity = preflight.integrity || {};
    const issues = Array.isArray(integrity.issues) ? integrity.issues : [];
    const errorCount = Number(integrity.errorCount ?? 0);
    const warningCount = Number(integrity.warningCount ?? 0);
    const preflightOk = Boolean(preflight.preflightOk) && errorCount === 0 && warningCount === 0;
    const preflightStatus = el('p', {
      id: 'w12-package-preflight-status',
      className: `fm-w12-note ${preflightOk ? 'fm-w12-note-ok' : 'fm-w12-note-warn'}`,
      text: preflightOk
        ? this.t('home.packagePreflightOk')
        : this.t('home.packagePreflightWarn', { errors: errorCount, warnings: warningCount }),
    });
    const issuesBox = issues.length > 0
      ? el('div', { id: 'w12-package-issues', className: 'fm-w12-stack-sm' }, issues.map((issue) => (
          el('div', { className: 'fm-w12-issue-item' }, [
            el('span', {
              className: 'fm-w12-mono',
              text: `[${String(issue.severity || 'warning').toUpperCase()}] ${issue.path || ''}${issue.message ? ` — ${issue.message}` : ''}`,
            }),
          ])
        )))
      : null;

    const resultBox = el('div', { id: 'w12-package-result' });
    const buildBtn = el('button', {
      id: 'w12-package-build-btn',
      type: 'button',
      className: 'fm-w12-btn fm-w12-btn-primary',
      text: this.t('home.packageBuild'),
      on: {
        click: async () => {
          buildBtn.disabled = true;
          try {
            const res = await this._api(`/api/projects/${pid}/package`, {
              method: 'POST',
              body: { dryRun: false },
            });
            clearEl(resultBox);
            resultBox.appendChild(el('div', { className: 'fm-w12-issue-item' }, [
              el('div', { className: 'fm-w12-note-ok', text: this.t('home.packageDone') }),
              el('div', { className: 'fm-w12-mono', text: `${this.t('home.packageOut')}: ${res.outRelPath}` }),
              el('div', { className: 'fm-w12-mono', text: `${this.t('home.packageSha')}: ${res.sha256}` }),
            ]));
            this._showToast(this.t('home.toastPackaged', { path: res.outRelPath }));
          } catch (err) {
            this._showToast(this.t('home.errPrefix', { error: err?.message }), true);
            buildBtn.disabled = false;
          }
        },
      },
    });

    this._openModal({
      modalId: 'w12-package-modal',
      title: `${this.t('home.packageTitle')} — ${proj.title || proj.projectId}`,
      restoreSelector,
      body: [
        el('div', { className: 'fm-home-section-label', text: this.t('home.packagePreflight') }),
        preflightStatus,
        issuesBox,
        el('p', { className: 'fm-w12-mono', text: this.t('home.packageFiles', { count: preflight.fileCount, bytes: preflight.totalBytes }) }),
        el('p', { className: 'fm-w12-note', text: this.t('home.packageNote') }),
        resultBox,
      ],
      footer: [
        el('button', { type: 'button', className: 'fm-w12-btn', text: this.t('home.btnClose'), on: { click: () => this._closeModal() } }),
        buildBtn,
      ],
    });
  }

  _openRenameModal(proj, restoreSelector = null) {
    const titleInput = el('input', { id: 'w12-ren-title', type: 'text', className: 'fm-w12-input', value: proj.title || '' });
    const slugInput = el('input', { id: 'w12-ren-slug', type: 'text', className: 'fm-w12-input fm-w12-mono', value: proj.projectId });
    const slugError = el('p', { id: 'w12-ren-slug-err', className: 'fm-w12-error', role: 'alert', hidden: true });
    slugInput.addEventListener('input', () => {
      slugError.hidden = true;
      slugError.textContent = '';
    });
    const descInput = el('textarea', { id: 'w12-ren-desc', className: 'fm-w12-textarea' });
    descInput.value = proj.description || '';
    const tagsInput = el('input', { id: 'w12-ren-tags', type: 'text', className: 'fm-w12-input', value: (proj.tags || []).join(', ') });

    const saveBtn = el('button', {
      type: 'button',
      className: 'fm-w12-btn fm-w12-btn-primary',
      text: this.t('home.btnSave'),
      on: {
        click: async () => {
          const nextSlug = nfc(slugInput.value).trim();
          if (!isValidManualSlug(nextSlug)) {
            slugError.textContent = nfc(this.t('home.errInvalidSlug'));
            slugError.hidden = false;
            slugInput.focus();
            return;
          }
          slugError.hidden = true;
          try {
            await this._api(`/api/projects/${encodeURIComponent(proj.projectId)}/rename`, {
              method: 'POST',
              body: {
                slug: nextSlug,
                title: titleInput.value,
                description: descInput.value,
                tags: tagsInput.value.split(',').map((s) => s.trim()).filter(Boolean),
              },
            });
            this._closeModal();
            this._showToast(this.t('home.toastRenamed', { name: titleInput.value || nextSlug }));
            await this.refresh();
          } catch (err) {
            this._showToast(this.t('home.errPrefix', { error: err?.message }), true);
          }
        },
      },
    });

    this._openModal({
      modalId: 'w12-rename-modal',
      title: this.t('home.renameTitle'),
      restoreSelector,
      body: [
        el('div', { className: 'fm-w12-field' }, [el('label', { className: 'fm-w12-label', for: 'w12-ren-title', text: this.t('home.fieldTitle') }), titleInput]),
        el('div', { className: 'fm-w12-field' }, [el('label', { className: 'fm-w12-label', for: 'w12-ren-slug', text: this.t('home.fieldSlug') }), slugInput, slugError]),
        el('div', { className: 'fm-w12-field' }, [el('label', { className: 'fm-w12-label', for: 'w12-ren-desc', text: this.t('home.fieldDesc') }), descInput]),
        el('div', { className: 'fm-w12-field' }, [el('label', { className: 'fm-w12-label', for: 'w12-ren-tags', text: this.t('home.fieldTags') }), tagsInput]),
      ],
      footer: [
        el('button', { type: 'button', className: 'fm-w12-btn', text: this.t('home.btnCancel'), on: { click: () => this._closeModal() } }),
        saveBtn,
      ],
    });
  }

  _openDeleteModal(proj, restoreSelector = null) {
    const confirmInput = el('input', {
      id: 'w12-del-confirm',
      type: 'text',
      className: 'fm-w12-input fm-w12-mono',
      placeholder: proj.projectId,
    });
    const deleteBtn = el('button', {
      id: 'w12-del-submit',
      type: 'button',
      className: 'fm-w12-btn fm-w12-btn-danger',
      disabled: true,
      text: this.t('home.deleteBtn'),
      on: {
        click: async () => {
          try {
            await this._api(`/api/projects/${encodeURIComponent(proj.projectId)}/delete`, {
              method: 'POST',
              body: { confirmSlug: confirmInput.value.trim() },
            });
            this._closeModal();
            this._showToast(this.t('home.toastDeleted', { name: proj.title || proj.projectId }));
            await this.refresh();
          } catch (err) {
            this._showToast(this.t('home.errPrefix', { error: err?.message }), true);
          }
        },
      },
    });
    confirmInput.addEventListener('input', () => {
      deleteBtn.disabled = confirmInput.value.trim() !== proj.projectId;
    });

    this._openModal({
      modalId: 'w12-delete-modal',
      title: this.t('home.deleteTitle'),
      restoreSelector,
      body: [
        el('p', { className: 'fm-w12-note', text: this.t('home.deleteWarn', { slug: proj.projectId }) }),
        confirmInput,
      ],
      footer: [
        el('button', { type: 'button', className: 'fm-w12-btn', text: this.t('home.btnCancel'), on: { click: () => this._closeModal() } }),
        deleteBtn,
      ],
    });
  }
}

export default {
  ProjectHomeController,
};

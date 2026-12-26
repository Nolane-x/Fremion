/**
 * Fremion Studio — Wave 12 System 2: Asset & Media Manager v2 UI (`W12-M5`, `ADR-059`)
 *
 * Pure browser ESM, zero external deps, zero unsafe DOM sinks, deterministic state,
 * zero inline style strings, strict Vietnamese NFC, registered via StudioPanelRegistry.
 * Leaves legacy `#left-panel-assets` DOM IDs 100% untouched.
 */

import { t, normalizeNfc } from '/i18n.js';

function getSvgNs() {
  return document.getElementById('stage-gizmo-overlay')?.namespaceURI
    || document.querySelector('svg')?.namespaceURI
    || '';
}

function nfc(v) {
  return normalizeNfc(v);
}

function trapModalTab(dialogEl, ev) {
  if (!dialogEl || ev.key !== 'Tab') return;
  const focusables = Array.from(dialogEl.querySelectorAll('button, input, select, textarea, [tabindex]:not([tabindex="-1"])'))
    .filter((node) => !node.disabled && !node.hidden && node.offsetParent !== null);
  if (focusables.length === 0) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;
  if (ev.shiftKey) {
    if (active === first || !dialogEl.contains(active)) {
      ev.preventDefault();
      last.focus();
    }
  } else if (active === last || !dialogEl.contains(active)) {
    ev.preventDefault();
    first.focus();
  }
}

function el(tag, className = '', attrs = {}) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (v === true) node.setAttribute(k, '');
    else node.setAttribute(k, String(v));
  }
  return node;
}

function svgEl(tag, attrs = {}) {
  const ns = getSvgNs();
  const node = ns ? document.createElementNS(ns, tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null) continue;
    node.setAttribute(k, String(v));
  }
  return node;
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function buildKindGlyph(kind) {
  const svg = svgEl('svg', { viewBox: '0 0 24 24', width: '22', height: '22', class: 'fm-w12-lib-glyph', 'aria-hidden': 'true' });
  if (kind === 'image' || kind === 'svg') {
    svg.appendChild(svgEl('rect', { x: '3', y: '4', width: '18', height: '16', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6' }));
    svg.appendChild(svgEl('circle', { cx: '8.5', cy: '9.5', r: '1.8', fill: 'currentColor' }));
    svg.appendChild(svgEl('path', { d: 'M4 18l5-5 4 4 3-3 4 4', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5' }));
  } else if (kind === 'audio') {
    svg.appendChild(svgEl('path', { d: 'M5 10v4h3l4 4V6L8 10H5z', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6' }));
    svg.appendChild(svgEl('path', { d: 'M15.5 8.5a5 5 0 0 1 0 7M18 6a8.5 8.5 0 0 1 0 12', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5' }));
  } else if (kind === 'video') {
    svg.appendChild(svgEl('rect', { x: '3', y: '5', width: '13', height: '14', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6' }));
    svg.appendChild(svgEl('path', { d: 'M16 10l5-3v10l-5-3z', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6' }));
  } else {
    svg.appendChild(svgEl('rect', { x: '4', y: '4', width: '16', height: '16', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6' }));
    svg.appendChild(svgEl('line', { x1: '8', y1: '9', x2: '16', y2: '9', stroke: 'currentColor', 'stroke-width': '1.5' }));
    svg.appendChild(svgEl('line', { x1: '8', y1: '13', x2: '14', y2: '13', stroke: 'currentColor', 'stroke-width': '1.5' }));
  }
  return svg;
}

export class AssetBrowserV2Controller {
  constructor(opts = {}) {
    this.panelRegistry = opts.panelRegistry ?? null;
    this.buildHeaders = opts.buildHeaders ?? (() => ({ 'Content-Type': 'application/json' }));
    this.onInsertAsset = opts.onInsertAsset ?? (async () => {});
    this.onStatus = opts.onStatus ?? (() => {});
    this.legacyAssetsPanelEl = opts.legacyAssetsPanelEl ?? null;
    this.getActiveProjectId = opts.getActiveProjectId ?? (() => null);

    this._ac = new AbortController();
    this._isOpen = false;
    this._refreshSeq = 0;
    this._auditSeq = 0;
    this._activeTab = 'browse';
    this._assets = [];
    this._folders = [];
    this._collections = [];
    this._usage = {};
    this._audit = null;
    this._selectedId = null;
    this._query = '';
    this._scopeFilter = 'all';
    this._kindFilter = 'all';
    this._sortBy = 'name';
    this._favoritesOnly = false;
    this._recentOnly = false;
    this._restoreFocusEl = null;

    this._mountTriggerButton();
    this._buildModal();
    this._registerPanel();
    this._bindEvents();
  }

  get isOpen() {
    return this._isOpen;
  }

  _mountTriggerButton() {
    if (!this.legacyAssetsPanelEl) return;
    if (document.getElementById('w12-open-asset-manager-btn')) {
      this._openBtn = document.getElementById('w12-open-asset-manager-btn');
      return;
    }
    const btn = el('button', 'fm-w12-btn fm-w12-btn-block fm-w12-lib-launch-btn', {
      id: 'w12-open-asset-manager-btn',
      type: 'button',
    });
    btn.textContent = t('w12.assets.openBtn');
    const inner = this.legacyAssetsPanelEl.querySelector('#panel-assets') || this.legacyAssetsPanelEl;
    inner.insertBefore(btn, inner.firstChild);
    this._openBtn = btn;
  }

  _buildModal() {
    this._backdrop = el('div', 'fm-w12-modal-backdrop', { id: 'w12-asset-manager-backdrop', hidden: true });
    this._dialog = el('div', 'fm-w12-modal fm-w12-lib-modal', {
      id: 'w12-asset-manager-modal',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'w12-asset-manager-title',
    });

    const header = el('div', 'fm-w12-lib-header');
    this._titleEl = el('h2', 'fm-w12-lib-title', { id: 'w12-asset-manager-title' });
    this._titleEl.textContent = t('w12.assets.title');

    const tabs = el('div', 'fm-w12-lib-tabs', { role: 'tablist' });
    this._tabBrowse = el('button', 'fm-w12-lib-tab is-active', {
      id: 'w12-assets-tab-browse',
      type: 'button',
      role: 'tab',
      'aria-selected': 'true',
    });
    this._tabBrowse.textContent = t('w12.assets.tabBrowse');
    this._tabAudit = el('button', 'fm-w12-lib-tab', {
      id: 'w12-assets-tab-audit',
      type: 'button',
      role: 'tab',
      'aria-selected': 'false',
    });
    this._tabAudit.textContent = t('w12.assets.tabAudit');
    tabs.appendChild(this._tabBrowse);
    tabs.appendChild(this._tabAudit);

    const headerActions = el('div', 'fm-w12-lib-header-actions');
    this._fileInput = el('input', '', {
      id: 'w12-assets-file-input',
      type: 'file',
      multiple: true,
      accept: '.png,.jpg,.jpeg,.webp,.svg,.mp4,.webm,.wav,.mp3,.woff2,.json,.geojson,.topojson',
      hidden: true,
    });
    this._importBtn = el('button', 'fm-w12-btn fm-w12-btn-primary', { id: 'w12-assets-import-btn', type: 'button' });
    this._importBtn.textContent = t('w12.assets.importBtn');
    this._closeBtn = el('button', 'fm-w12-btn', { id: 'w12-assets-close-btn', type: 'button', 'aria-label': t('w12.assets.close') });
    this._closeBtn.textContent = '×';
    headerActions.appendChild(this._fileInput);
    headerActions.appendChild(this._importBtn);
    headerActions.appendChild(this._closeBtn);

    header.appendChild(this._titleEl);
    header.appendChild(tabs);
    header.appendChild(headerActions);

    // Filter toolbar
    this._toolbar = el('div', 'fm-w12-lib-toolbar');
    this._searchInput = el('input', 'fm-w12-lib-input', {
      id: 'w12-assets-search',
      type: 'search',
      placeholder: t('w12.assets.searchPlaceholder'),
      'aria-label': t('w12.assets.labelSearch'),
      autocomplete: 'off',
    });
    this._scopeSelect = el('select', 'fm-w12-lib-select', { id: 'w12-assets-scope', 'aria-label': t('w12.assets.labelScope') });
    this._kindSelect = el('select', 'fm-w12-lib-select', { id: 'w12-assets-kind', 'aria-label': t('w12.assets.labelKind') });
    this._sortSelect = el('select', 'fm-w12-lib-select', { id: 'w12-assets-sort', 'aria-label': t('w12.assets.labelSort') });
    this._favBtn = el('button', 'fm-w12-chip-btn', { id: 'w12-assets-fav-filter', type: 'button', 'aria-pressed': 'false' });
    this._favBtn.textContent = t('w12.assets.favOnly');
    this._recentBtn = el('button', 'fm-w12-chip-btn', { id: 'w12-assets-recent-filter', type: 'button', 'aria-pressed': 'false' });
    this._recentBtn.textContent = t('w12.assets.recentOnly');
    this._populateSelects();

    this._toolbar.appendChild(this._searchInput);
    this._toolbar.appendChild(this._scopeSelect);
    this._toolbar.appendChild(this._kindSelect);
    this._toolbar.appendChild(this._sortSelect);
    this._toolbar.appendChild(this._favBtn);
    this._toolbar.appendChild(this._recentBtn);

    // Drop zone
    this._dropZone = el('div', 'fm-w12-dropzone', { id: 'w12-assets-dropzone' });
    this._dropZone.textContent = t('w12.assets.dropHint');

    // Browse body: grid + inspector
    this._browseBody = el('div', 'fm-w12-lib-split', { id: 'w12-assets-browse-body' });
    this._gridEl = el('div', 'fm-w12-asset-grid', { id: 'w12-assets-grid' });
    this._inspectorEl = el('div', 'fm-w12-lib-inspector', { id: 'w12-assets-inspector' });
    this._browseBody.appendChild(this._gridEl);
    this._browseBody.appendChild(this._inspectorEl);

    // Audit body
    this._auditBody = el('div', 'fm-w12-lib-audit-body', { id: 'w12-assets-audit-body', hidden: true });

    this._dialog.appendChild(header);
    this._dialog.appendChild(this._toolbar);
    this._dialog.appendChild(this._dropZone);
    this._dialog.appendChild(this._browseBody);
    this._dialog.appendChild(this._auditBody);
    this._backdrop.appendChild(this._dialog);
    document.body.appendChild(this._backdrop);
  }

  _populateSelects() {
    this._scopeSelect.textContent = '';
    for (const [val, key] of [['all', 'w12.assets.scopeAll'], ['shared', 'w12.assets.scopeShared'], ['project', 'w12.assets.scopeProject']]) {
      const o = el('option', '', { value: val });
      o.textContent = t(key);
      this._scopeSelect.appendChild(o);
    }
    this._scopeSelect.value = this._scopeFilter;

    this._kindSelect.textContent = '';
    for (const [val, key] of [
      ['all', 'w12.assets.kindAll'],
      ['image', 'w12.assets.kindImage'],
      ['svg', 'w12.assets.kindSvg'],
      ['video', 'w12.assets.kindVideo'],
      ['audio', 'w12.assets.kindAudio'],
      ['font', 'w12.assets.kindFont'],
      ['pose', 'w12.assets.kindPose'],
      ['map', 'w12.assets.kindMap'],
    ]) {
      const o = el('option', '', { value: val });
      o.textContent = t(key);
      this._kindSelect.appendChild(o);
    }
    this._kindSelect.value = this._kindFilter;

    this._sortSelect.textContent = '';
    for (const [val, key] of [['name', 'w12.assets.sortName'], ['size', 'w12.assets.sortSize'], ['kind', 'w12.assets.sortKind'], ['recent', 'w12.assets.sortRecent']]) {
      const o = el('option', '', { value: val });
      o.textContent = t(key);
      this._sortSelect.appendChild(o);
    }
    this._sortSelect.value = this._sortBy;
  }

  _registerPanel() {
    if (!this.panelRegistry || this.panelRegistry.get('w12-asset-manager')) return;
    this.panelRegistry.register({
      id: 'w12-asset-manager',
      slot: 'stage-overlay',
      labelKey: 'w12.assets.title',
      order: 92,
      element: this._backdrop,
    });
  }

  _bindEvents() {
    const sig = this._ac.signal;
    this._openBtn?.addEventListener('click', () => {
      this.open({ restoreFocusEl: this._openBtn });
    }, { signal: sig });
    this._closeBtn.addEventListener('click', () => this.close(), { signal: sig });
    this._backdrop.addEventListener('click', (ev) => {
      if (ev.target === this._backdrop) this.close();
    }, { signal: sig });
    document.addEventListener('keydown', (ev) => {
      if (!this._isOpen) return;
      if (ev.key === 'Escape') {
        if (ev.isComposing || ev.defaultPrevented) return;
        ev.preventDefault();
        this.close();
        return;
      }
      if (ev.key === 'Tab') {
        trapModalTab(this._dialog, ev);
      }
    }, { signal: sig });

    this._tabBrowse.addEventListener('click', () => this._setTab('browse'), { signal: sig });
    this._tabAudit.addEventListener('click', () => this._setTab('audit'), { signal: sig });

    this._importBtn.addEventListener('click', () => this._fileInput.click(), { signal: sig });
    this._fileInput.addEventListener('change', async () => {
      const files = Array.from(this._fileInput.files || []);
      this._fileInput.value = '';
      for (const f of files) {
        await this.importFileObject(f);
      }
    }, { signal: sig });

    this._dropZone.addEventListener('dragover', (ev) => {
      ev.preventDefault();
      this._dropZone.classList.add('is-dragover');
    }, { signal: sig });
    this._dropZone.addEventListener('dragleave', () => {
      this._dropZone.classList.remove('is-dragover');
    }, { signal: sig });
    this._dropZone.addEventListener('drop', async (ev) => {
      ev.preventDefault();
      this._dropZone.classList.remove('is-dragover');
      const files = Array.from(ev.dataTransfer?.files || []);
      for (const f of files) {
        await this.importFileObject(f);
      }
    }, { signal: sig });

    this._searchInput.addEventListener('input', () => {
      this._query = this._searchInput.value;
      this.refresh();
    }, { signal: sig });
    this._scopeSelect.addEventListener('change', () => {
      this._scopeFilter = this._scopeSelect.value;
      this.refresh();
    }, { signal: sig });
    this._kindSelect.addEventListener('change', () => {
      this._kindFilter = this._kindSelect.value;
      this.refresh();
    }, { signal: sig });
    this._sortSelect.addEventListener('change', () => {
      this._sortBy = this._sortSelect.value;
      this.refresh();
    }, { signal: sig });
    this._favBtn.addEventListener('click', () => {
      this._favoritesOnly = !this._favoritesOnly;
      this._favBtn.setAttribute('aria-pressed', String(this._favoritesOnly));
      this._favBtn.classList.toggle('is-active', this._favoritesOnly);
      this.refresh();
    }, { signal: sig });
    this._recentBtn.addEventListener('click', () => {
      this._recentOnly = !this._recentOnly;
      this._recentBtn.setAttribute('aria-pressed', String(this._recentOnly));
      this._recentBtn.classList.toggle('is-active', this._recentOnly);
      this.refresh();
    }, { signal: sig });
  }

  _scopeQuery() {
    const pid = this.getActiveProjectId?.();
    return pid ? `projectId=${encodeURIComponent(pid)}` : '';
  }

  async _fetchJson(url, opts = {}) {
    const res = await fetch(url, {
      ...opts,
      headers: {
        ...this.buildHeaders(),
        ...(opts.headers || {}),
      },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  _setTab(tab) {
    this._activeTab = tab === 'audit' ? 'audit' : 'browse';
    const isBrowse = this._activeTab === 'browse';
    this._tabBrowse.classList.toggle('is-active', isBrowse);
    this._tabBrowse.setAttribute('aria-selected', String(isBrowse));
    this._tabAudit.classList.toggle('is-active', !isBrowse);
    this._tabAudit.setAttribute('aria-selected', String(!isBrowse));
    this._browseBody.hidden = !isBrowse;
    this._toolbar.hidden = !isBrowse;
    this._dropZone.hidden = !isBrowse;
    this._auditBody.hidden = isBrowse;
    if (!isBrowse) this.loadAudit();
  }

  async open({ restoreFocusEl = null } = {}) {
    this._restoreFocusEl = restoreFocusEl || document.activeElement;
    this._isOpen = true;
    this._backdrop.hidden = false;
    await this.refresh();
    if (!this._isOpen) return;
    this._searchInput.focus();
  }

  close() {
    if (!this._isOpen) return;
    this._isOpen = false;
    this._refreshSeq += 1;
    this._auditSeq += 1;
    this._backdrop.hidden = true;
    this._gridEl.textContent = '';
    if (this._auditBody) this._auditBody.textContent = '';
    if (this._restoreFocusEl && typeof this._restoreFocusEl.focus === 'function') {
      this._restoreFocusEl.focus();
    }
  }

  async refresh() {
    if (!this._isOpen) return;
    const seq = ++this._refreshSeq;
    const params = new URLSearchParams();
    const pid = this.getActiveProjectId?.();
    if (pid) params.set('projectId', pid);
    if (this._scopeFilter !== 'all') params.set('scope', this._scopeFilter);
    if (this._kindFilter !== 'all') params.set('kind', this._kindFilter);
    if (this._query.trim()) params.set('q', this._query.trim());
    if (this._sortBy) params.set('sort', this._sortBy);
    if (this._favoritesOnly) params.set('favorites', '1');
    if (this._recentOnly) params.set('recent', '1');
    try {
      const [listRes, usageRes] = await Promise.all([
        this._fetchJson(`/api/assets/v2?${params.toString()}`),
        this._fetchJson(`/api/assets/v2/usage${pid ? `?projectId=${encodeURIComponent(pid)}` : ''}`),
      ]);
      if (seq !== this._refreshSeq || !this._isOpen) return;
      this._assets = Array.isArray(listRes.assets) ? listRes.assets : [];
      this._folders = Array.isArray(listRes.folders) ? listRes.folders : [];
      this._collections = Array.isArray(listRes.collections) ? listRes.collections : [];
      this._usage = usageRes.usage || {};
      if (!this._selectedId && this._assets.length > 0) this._selectedId = this._assets[0].id;
      this._renderGrid();
      this._renderInspector();
    } catch (err) {
      if (seq !== this._refreshSeq || !this._isOpen) return;
      this.onStatus(err.message, 'error');
    }
  }

  async loadAudit() {
    if (!this._isOpen) return;
    const seq = ++this._auditSeq;
    const q = this._scopeQuery();
    try {
      const data = await this._fetchJson(`/api/assets/v2/audit${q ? `?${q}` : ''}`);
      if (seq !== this._auditSeq || !this._isOpen) return;
      this._audit = data.audit || data;
      this._renderAudit();
    } catch (err) {
      if (seq !== this._auditSeq || !this._isOpen) return;
      this.onStatus(err.message, 'error');
    }
  }

  async importFileObject(file) {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let binary = '';
    const chunk = 8192;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    const b64 = btoa(binary);
    return this.importPayload({ filename: file.name, dataBase64: b64 });
  }

  async importPayload(payload) {
    const q = this._scopeQuery();
    try {
      const data = await this._fetchJson(`/api/assets/v2/import${q ? `?${q}` : ''}`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      this._selectedId = data.asset?.id || this._selectedId;
      this.onStatus(
        t(data.deduplicated ? 'w12.assets.dedupOk' : 'w12.assets.importedOk', { name: nfc(data.asset?.name || payload.filename) }),
        'info',
      );
      await this.refresh();
      return data;
    } catch (err) {
      this.onStatus(err.message, 'error');
      throw err;
    }
  }

  _renderGrid() {
    this._gridEl.textContent = '';
    if (this._assets.length === 0) {
      const empty = el('div', 'fm-w12-lib-empty');
      empty.textContent = t('w12.assets.empty');
      this._gridEl.appendChild(empty);
      return;
    }
    for (const asset of this._assets) {
      const card = el('button', 'fm-w12-asset-card', {
        type: 'button',
        'data-w12-asset-id': asset.id,
        'data-w12-asset-scope': asset.scope,
      });
      if (asset.id === this._selectedId) card.classList.add('is-selected');

      const thumb = el('div', 'fm-w12-asset-thumb');
      if ((asset.kind === 'image' || asset.kind === 'svg') && asset.url) {
        const img = el('img', 'fm-w12-asset-img', {
          src: asset.url,
          alt: nfc(asset.name),
          loading: (asset.scope === 'project' || asset.id === this._selectedId) ? 'eager' : 'lazy',
        });
        thumb.appendChild(img);
      } else {
        thumb.appendChild(buildKindGlyph(asset.kind));
      }

      const meta = el('div', 'fm-w12-asset-card-meta');
      const title = el('div', 'fm-w12-asset-card-name');
      title.textContent = nfc(asset.name);
      const sub = el('div', 'fm-w12-asset-card-sub');
      const badge = `${asset.kind.toUpperCase()} · ${formatBytes(asset.bytes)}${asset.favorite ? ' · ★' : ''}`;
      sub.textContent = badge;
      meta.appendChild(title);
      meta.appendChild(sub);

      card.appendChild(thumb);
      card.appendChild(meta);
      card.addEventListener('click', () => {
        this._selectedId = asset.id;
        this._renderGrid();
        this._renderInspector();
      });
      this._gridEl.appendChild(card);
    }
  }

  _renderInspector() {
    this._inspectorEl.textContent = '';
    const asset = this._assets.find((a) => a.id === this._selectedId);
    if (!asset) return;

    const head = el('div', 'fm-w12-lib-insp-head');
    const nameEl = el('div', 'fm-w12-lib-insp-name');
    nameEl.textContent = nfc(asset.name);
    const favBtn = el('button', 'fm-w12-btn fm-w12-btn-xs', {
      id: 'w12-asset-fav-toggle',
      type: 'button',
      'aria-pressed': String(Boolean(asset.favorite)),
    });
    favBtn.textContent = asset.favorite ? '★' : '☆';
    favBtn.addEventListener('click', async () => {
      try {
        const q = this._scopeQuery();
        await this._fetchJson(`/api/assets/v2/${encodeURIComponent(asset.id)}${q ? `?${q}` : ''}`, {
          method: 'PATCH',
          body: JSON.stringify({ favorite: !asset.favorite }),
        });
        await this.refresh();
      } catch (err) {
        this.onStatus(err.message, 'error');
      }
    });
    head.appendChild(nameEl);
    head.appendChild(favBtn);
    this._inspectorEl.appendChild(head);

    if (asset.kind === 'audio' && asset.url) {
      const audio = el('audio', 'fm-w12-audio-preview', { controls: true, preload: 'none', src: asset.url });
      this._inspectorEl.appendChild(audio);
    }

    const facts = [
      [t('w12.assets.factPath'), asset.relPath],
      [t('w12.assets.factScope'), asset.scope],
      [t('w12.assets.factFormat'), `${asset.mime} (${formatBytes(asset.bytes)})`],
      ...(asset.width && asset.height ? [[t('w12.assets.factDims'), `${asset.width}×${asset.height} (${asset.aspectRatio || '-'})`]] : []),
      ...(asset.durationSec ? [[t('w12.assets.factDuration'), `${asset.durationSec}s · ${asset.sampleRate || '-'}Hz`]] : []),
      ...(asset.sha256 ? [[t('w12.assets.factSha256'), `${asset.sha256.slice(0, 16)}…`]] : []),
    ];
    const dl = el('div', 'fm-w12-meta-list');
    for (const [k, v] of facts) {
      const row = el('div', 'fm-w12-meta-row');
      const kl = el('span', 'fm-w12-meta-k');
      kl.textContent = k;
      const vl = el('span', 'fm-w12-meta-v');
      vl.textContent = String(v);
      row.appendChild(kl);
      row.appendChild(vl);
      dl.appendChild(row);
    }
    this._inspectorEl.appendChild(dl);

    // Tag & Folder editor
    const orgRow = el('div', 'fm-w12-lib-form-row');
    const tagLbl = el('label', 'fm-w12-lib-label', { for: 'w12-asset-tag-input' });
    tagLbl.textContent = t('w12.assets.labelTags');
    const tagInput = el('input', 'fm-w12-lib-input', {
      id: 'w12-asset-tag-input',
      type: 'text',
      placeholder: t('w12.assets.tagPlaceholder'),
      value: (asset.tags || []).join(', '),
    });
    const folderLbl = el('label', 'fm-w12-lib-label', { for: 'w12-asset-folder-input' });
    folderLbl.textContent = t('w12.assets.labelFolder');
    const folderInput = el('input', 'fm-w12-lib-input', {
      id: 'w12-asset-folder-input',
      type: 'text',
      placeholder: t('w12.assets.folderPlaceholder'),
      value: asset.folder || '',
    });
    const saveMetaBtn = el('button', 'fm-w12-btn fm-w12-btn-xs', { id: 'w12-asset-save-meta-btn', type: 'button' });
    saveMetaBtn.textContent = t('w12.assets.saveMetaBtn');
    saveMetaBtn.addEventListener('click', async () => {
      try {
        const tags = tagInput.value.split(',').map((s) => nfc(s).trim()).filter(Boolean);
        const q = this._scopeQuery();
        await this._fetchJson(`/api/assets/v2/${encodeURIComponent(asset.id)}${q ? `?${q}` : ''}`, {
          method: 'PATCH',
          body: JSON.stringify({ tags, folder: folderInput.value.trim() }),
        });
        this.onStatus(t('w12.assets.metaSavedOk'), 'info');
        await this.refresh();
      } catch (err) {
        this.onStatus(err.message, 'error');
      }
    });
    orgRow.appendChild(tagLbl);
    orgRow.appendChild(tagInput);
    orgRow.appendChild(folderLbl);
    orgRow.appendChild(folderInput);
    orgRow.appendChild(saveMetaBtn);
    this._inspectorEl.appendChild(orgRow);

    const confirmSlot = el('div', '', { id: 'w12-asset-confirm-slot', hidden: true });
    const showConfirm = (messageText, onConfirm) => {
      confirmSlot.textContent = '';
      const bar = el('div', 'fm-w12-inline-confirm', { role: 'alertdialog' });
      const msg = el('span', '');
      msg.textContent = messageText;
      const okBtn = el('button', 'fm-w12-btn fm-w12-btn-danger fm-w12-btn-xs', { id: 'w12-asset-confirm-ok', type: 'button' });
      okBtn.textContent = t('w12.assets.confirmBtn');
      const cancelBtn = el('button', 'fm-w12-btn fm-w12-btn-xs', { id: 'w12-asset-confirm-cancel', type: 'button' });
      cancelBtn.textContent = t('w12.assets.cancelBtn');
      cancelBtn.addEventListener('click', () => {
        confirmSlot.hidden = true;
        confirmSlot.textContent = '';
      });
      okBtn.addEventListener('click', async () => {
        confirmSlot.hidden = true;
        confirmSlot.textContent = '';
        await onConfirm();
      });
      bar.appendChild(msg);
      bar.appendChild(okBtn);
      bar.appendChild(cancelBtn);
      confirmSlot.appendChild(bar);
      confirmSlot.hidden = false;
      cancelBtn.focus();
    };

    if (asset.scope === 'project') {
      const fileOpsRow = el('div', 'fm-w12-lib-form-row');
      const renameLbl = el('label', 'fm-w12-lib-label', { for: 'w12-asset-rename-input' });
      renameLbl.textContent = t('w12.assets.renameBtn');
      const renameInput = el('input', 'fm-w12-lib-input', {
        id: 'w12-asset-rename-input',
        type: 'text',
        value: nfc(asset.name),
      });
      const fileOpsActions = el('div', 'fm-w12-lib-actions');
      const renameBtn = el('button', 'fm-w12-btn fm-w12-btn-xs', { id: 'w12-asset-rename-btn', type: 'button' });
      renameBtn.textContent = t('w12.assets.renameBtn');
      renameBtn.addEventListener('click', async () => {
        const newName = nfc(renameInput.value).trim();
        if (!newName || newName === asset.name) return;
        try {
          const q = this._scopeQuery();
          const res = await this._fetchJson(`/api/assets/v2/rename${q ? `?${q}` : ''}`, {
            method: 'POST',
            body: JSON.stringify({ relPath: asset.relPath, newName }),
          });
          this._selectedId = res.newId || this._selectedId;
          this.onStatus(t('w12.assets.renamedOk', { name: newName }), 'info');
          await this.refresh();
        } catch (err) {
          this.onStatus(err.message, 'error');
        }
      });

      const moveBtn = el('button', 'fm-w12-btn fm-w12-btn-xs', { id: 'w12-asset-move-btn', type: 'button' });
      moveBtn.textContent = t('w12.assets.moveBtn');
      moveBtn.addEventListener('click', async () => {
        const targetFolder = folderInput.value.trim();
        const currentFolder = asset.relPath.includes('/')
          ? asset.relPath.split('/').slice(1, -1).join('/')
          : '';
        if (!targetFolder && !currentFolder) {
          this.onStatus(t('w12.assets.moveEmptyError'), 'warning');
          return;
        }
        if (targetFolder === currentFolder) {
          this.onStatus(t('w12.assets.movedOk', { folder: targetFolder ? `media/${targetFolder}` : 'media/' }), 'info');
          return;
        }
        try {
          const q = this._scopeQuery();
          const res = await this._fetchJson(`/api/assets/v2/move${q ? `?${q}` : ''}`, {
            method: 'POST',
            body: JSON.stringify({ relPath: asset.relPath, targetFolder }),
          });
          this._selectedId = res.newId || this._selectedId;
          this.onStatus(t('w12.assets.movedOk', { folder: targetFolder ? `media/${targetFolder}` : 'media/' }), 'info');
          await this.refresh();
        } catch (err) {
          this.onStatus(err.message, 'error');
        }
      });

      const replaceInput = el('input', '', {
        id: 'w12-asset-replace-input',
        type: 'file',
        accept: '.png,.jpg,.jpeg,.webp,.svg,.mp4,.webm,.wav,.mp3,.woff2,.json,.geojson,.topojson',
        hidden: true,
      });
      replaceInput.addEventListener('change', async () => {
        const file = replaceInput.files?.[0];
        replaceInput.value = '';
        if (!file) return;
        try {
          const buf = await file.arrayBuffer();
          const bytes = new Uint8Array(buf);
          let binary = '';
          const chunk = 8192;
          for (let i = 0; i < bytes.length; i += chunk) {
            binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
          }
          const q = this._scopeQuery();
          await this._fetchJson(`/api/assets/v2/replace${q ? `?${q}` : ''}`, {
            method: 'POST',
            body: JSON.stringify({ relPath: asset.relPath, dataBase64: btoa(binary) }),
          });
          this.onStatus(t('w12.assets.replacedOk', { name: nfc(asset.name) }), 'info');
          await this.refresh();
        } catch (err) {
          this.onStatus(err.message, 'error');
        }
      });
      const replaceBtn = el('button', 'fm-w12-btn fm-w12-btn-xs', { id: 'w12-asset-replace-btn', type: 'button' });
      replaceBtn.textContent = t('w12.assets.replaceBtn');
      replaceBtn.addEventListener('click', () => {
        showConfirm(t('w12.assets.confirmReplace', { name: nfc(asset.name) }), async () => {
          replaceInput.click();
        });
      });

      fileOpsActions.appendChild(renameBtn);
      fileOpsActions.appendChild(moveBtn);
      fileOpsActions.appendChild(replaceBtn);
      fileOpsRow.appendChild(renameLbl);
      fileOpsRow.appendChild(renameInput);
      fileOpsRow.appendChild(replaceInput);
      fileOpsRow.appendChild(fileOpsActions);
      this._inspectorEl.appendChild(fileOpsRow);
    }

    // Actions
    const actions = el('div', 'fm-w12-lib-actions');
    const isVisual = asset.kind === 'svg' || asset.kind === 'image';
    const insertBtn = el('button', 'fm-w12-btn fm-w12-btn-primary', {
      id: 'w12-asset-insert-btn',
      type: 'button',
      disabled: !isVisual,
      title: isVisual ? t('w12.assets.insertBtn') : t('w12.assets.insertNonVisualTip'),
    });
    insertBtn.textContent = t('w12.assets.insertBtn');
    insertBtn.addEventListener('click', async () => {
      if (!isVisual) return;
      try {
        await this.onInsertAsset(asset);
        this.onStatus(t('w12.assets.insertedOk', { name: nfc(asset.name) }), 'info');
      } catch (err) {
        this.onStatus(err.message, 'error');
      }
    });
    actions.appendChild(insertBtn);

    if (asset.scope === 'project') {
      const delBtn = el('button', 'fm-w12-btn fm-w12-btn-danger', { id: 'w12-asset-delete-btn', type: 'button' });
      delBtn.textContent = t('w12.assets.deleteBtn');
      delBtn.addEventListener('click', () => {
        showConfirm(t('w12.assets.confirmDelete', { name: nfc(asset.name) }), async () => {
          try {
            const q = this._scopeQuery();
            await this._fetchJson(`/api/assets/v2/delete${q ? `?${q}` : ''}`, {
              method: 'POST',
              body: JSON.stringify({ relPath: asset.relPath }),
            });
            this.onStatus(t('w12.assets.deletedOk', { name: nfc(asset.name) }), 'info');
            this._selectedId = null;
            await this.refresh();
          } catch (err) {
            this.onStatus(err.message, 'error');
          }
        });
      });
      actions.appendChild(delBtn);
    }
    this._inspectorEl.appendChild(actions);
    this._inspectorEl.appendChild(confirmSlot);

    // Used In list
    const usageHead = el('div', 'fm-w12-lib-subhead');
    usageHead.textContent = t('w12.assets.usedIn');
    this._inspectorEl.appendChild(usageHead);
    const refs = this._usage[asset.relPath] || [];
    if (refs.length === 0) {
      const none = el('div', 'fm-w12-lib-hint');
      none.textContent = t('w12.assets.noUsage');
      this._inspectorEl.appendChild(none);
    } else {
      const list = el('div', 'fm-w12-usage-list');
      for (const r of refs.slice(0, 12)) {
        const item = el('div', 'fm-w12-usage-item');
        item.textContent = `${r.sceneRelPath}:${r.line}${r.nodeId ? ` (${r.nodeId})` : ''}`;
        list.appendChild(item);
      }
      this._inspectorEl.appendChild(list);
    }
  }

  _renderAudit() {
    this._auditBody.textContent = '';
    const audit = this._audit;
    if (!audit) return;
    if (audit.ok && audit.duplicates.length === 0 && audit.unused.length === 0 && (audit.invalidPath || []).length === 0) {
      const clean = el('div', 'fm-w12-lib-empty');
      clean.textContent = t('w12.assets.auditClean');
      this._auditBody.appendChild(clean);
      return;
    }

    const section = (titleKey, items, renderItem) => {
      const wrap = el('div', 'fm-w12-audit-section');
      const h = el('h3', 'fm-w12-lib-subhead');
      h.textContent = `${t(titleKey)} (${items.length})`;
      wrap.appendChild(h);
      for (const it of items) wrap.appendChild(renderItem(it));
      this._auditBody.appendChild(wrap);
    };

    if ((audit.invalidPath || []).length > 0) {
      section('w12.assets.auditInvalidPath', audit.invalidPath, (inv) => {
        const row = el('div', 'fm-w12-audit-row', { 'data-severity': 'warning' });
        row.textContent = `${inv.ref} (${(inv.refs || []).map((r) => `${r.sceneRelPath}:${r.line}`).join(', ')})`;
        return row;
      });
    }

    section('w12.assets.auditMissing', audit.missing || [], (m) => {
      const row = el('div', 'fm-w12-audit-row');
      const lbl = el('span', 'fm-w12-meta-v');
      lbl.textContent = m.ref;
      const inp = el('input', 'fm-w12-lib-input', {
        type: 'text',
        placeholder: t('w12.assets.relinkTargetPlaceholder'),
        'aria-label': t('w12.assets.labelRelink'),
      });
      const btn = el('button', 'fm-w12-btn fm-w12-btn-xs', { type: 'button' });
      btn.textContent = t('w12.assets.relinkBtn');
      btn.addEventListener('click', async () => {
        if (!inp.value.trim()) return;
        try {
          const q = this._scopeQuery();
          await this._fetchJson(`/api/assets/v2/relink${q ? `?${q}` : ''}`, {
            method: 'POST',
            body: JSON.stringify({ oldRef: m.ref, newRef: inp.value.trim() }),
          });
          await this.loadAudit();
        } catch (err) {
          this.onStatus(err.message, 'error');
        }
      });
      row.appendChild(lbl);
      row.appendChild(inp);
      row.appendChild(btn);
      return row;
    });

    section('w12.assets.auditDuplicates', audit.duplicates || [], (d) => {
      const row = el('div', 'fm-w12-audit-row');
      row.textContent = `${d.sha256.slice(0, 12)}… → ${d.items.map((i) => i.relPath).join(', ')}`;
      return row;
    });

    section('w12.assets.auditUnused', audit.unused || [], (u) => {
      const row = el('div', 'fm-w12-audit-row');
      row.textContent = `${u.relPath} (${formatBytes(u.bytes)})`;
      return row;
    });
  }

  handleServerUpdate() {
    if (this._isOpen) {
      if (this._activeTab === 'audit') this.loadAudit();
      else this.refresh();
    }
  }

  refreshLanguage() {
    if (this._openBtn) this._openBtn.textContent = t('w12.assets.openBtn');
    this._titleEl.textContent = t('w12.assets.title');
    this._tabBrowse.textContent = t('w12.assets.tabBrowse');
    this._tabAudit.textContent = t('w12.assets.tabAudit');
    this._importBtn.textContent = t('w12.assets.importBtn');
    this._closeBtn.setAttribute('aria-label', t('w12.assets.close'));
    this._searchInput.placeholder = t('w12.assets.searchPlaceholder');
    this._searchInput.setAttribute('aria-label', t('w12.assets.labelSearch'));
    this._scopeSelect.setAttribute('aria-label', t('w12.assets.labelScope'));
    this._kindSelect.setAttribute('aria-label', t('w12.assets.labelKind'));
    this._sortSelect.setAttribute('aria-label', t('w12.assets.labelSort'));
    this._dropZone.textContent = t('w12.assets.dropHint');
    this._favBtn.textContent = t('w12.assets.favOnly');
    this._recentBtn.textContent = t('w12.assets.recentOnly');
    this._populateSelects();
    if (this._isOpen) {
      this._renderGrid();
      this._renderInspector();
      if (this._activeTab === 'audit') this._renderAudit();
    }
  }

  dispose() {
    this._ac.abort();
    this._backdrop?.remove();
    this._openBtn?.remove();
  }
}

export default AssetBrowserV2Controller;

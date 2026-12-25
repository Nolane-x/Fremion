/**
 * Fremion Studio — Wave 12 System 9: Reusable Components & Templates Panel (`W12-M5`, `ADR-059`)
 *
 * Pure browser ESM, zero external deps, zero unsafe DOM sinks, deterministic state,
 * zero inline style strings, uses `data-w12-comp-id` exclusively, strict Vietnamese NFC.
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

function buildThumbnailSvg(kind) {
  const svg = svgEl('svg', { viewBox: '0 0 120 64', class: 'fm-w12-comp-thumb', 'aria-hidden': 'true' });
  svg.appendChild(svgEl('rect', { x: '0', y: '0', width: '120', height: '64', fill: '#0e0e12' }));
  if (kind === 'title' || kind === 'chapter' || kind === 'outro') {
    svg.appendChild(svgEl('rect', { x: '24', y: '22', width: '72', height: '8', fill: '#f5f5f7' }));
    svg.appendChild(svgEl('rect', { x: '42', y: '36', width: '36', height: '3', fill: '#eab308' }));
  } else if (kind === 'lower_third') {
    svg.appendChild(svgEl('rect', { x: '12', y: '38', width: '3', height: '16', fill: '#60a5fa' }));
    svg.appendChild(svgEl('rect', { x: '20', y: '40', width: '58', height: '5', fill: '#f5f5f7' }));
    svg.appendChild(svgEl('rect', { x: '20', y: '49', width: '38', height: '4', fill: '#8f8f98' }));
  } else if (kind === 'math' || kind === 'proof') {
    svg.appendChild(svgEl('rect', { x: '16', y: '14', width: '88', height: '36', fill: 'none', stroke: '#eab308', 'stroke-width': '1.5' }));
    svg.appendChild(svgEl('line', { x1: '30', y1: '32', x2: '90', y2: '32', stroke: '#f5f5f7', 'stroke-width': '2' }));
  } else if (kind === 'stat') {
    svg.appendChild(svgEl('rect', { x: '30', y: '18', width: '60', height: '20', fill: '#eab308' }));
    svg.appendChild(svgEl('rect', { x: '42', y: '44', width: '36', height: '4', fill: '#8f8f98' }));
  } else {
    svg.appendChild(svgEl('rect', { x: '16', y: '12', width: '88', height: '40', fill: '#18181f', stroke: '#32323a', 'stroke-width': '1.5' }));
    svg.appendChild(svgEl('line', { x1: '60', y1: '12', x2: '60', y2: '52', stroke: '#32323a', 'stroke-width': '1' }));
  }
  return svg;
}

export class ComponentLibraryController {
  constructor(opts = {}) {
    this.panelRegistry = opts.panelRegistry ?? null;
    this.buildHeaders = opts.buildHeaders ?? (() => ({ 'Content-Type': 'application/json' }));
    this.getSelectedNodeSnapshot = opts.getSelectedNodeSnapshot ?? (() => null);
    this.getLinkedInstances = opts.getLinkedInstances ?? (() => []);
    this.onAfterSceneMutation = opts.onAfterSceneMutation ?? (async () => {});
    this.onStatus = opts.onStatus ?? (() => {});
    this.getActiveProjectId = opts.getActiveProjectId ?? (() => null);

    this._ac = new AbortController();
    this._isOpen = false;
    this._activeTab = 'library';
    this._components = [];
    this._selectedId = null;
    this._scopeFilter = 'all';
    this._query = '';
    this._restoreFocusEl = null;

    this._buildModal();
    this._registerPanel();
    this._bindEvents();
  }

  get isOpen() {
    return this._isOpen;
  }

  _buildModal() {
    this._backdrop = el('div', 'fm-w12-modal-backdrop', { id: 'w12-comp-lib-backdrop', hidden: true });
    this._dialog = el('div', 'fm-w12-modal fm-w12-lib-modal', {
      id: 'w12-comp-lib-modal',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'w12-comp-lib-title',
    });

    const header = el('div', 'fm-w12-lib-header');
    this._titleEl = el('h2', 'fm-w12-lib-title', { id: 'w12-comp-lib-title' });
    this._titleEl.textContent = t('w12.comp.title');

    const tabs = el('div', 'fm-w12-lib-tabs', { role: 'tablist' });
    this._tabLib = el('button', 'fm-w12-lib-tab is-active', { id: 'w12-comp-tab-library', type: 'button', role: 'tab', 'aria-selected': 'true' });
    this._tabLib.textContent = t('w12.comp.tabLibrary');
    this._tabInst = el('button', 'fm-w12-lib-tab', { id: 'w12-comp-tab-instances', type: 'button', role: 'tab', 'aria-selected': 'false' });
    this._tabInst.textContent = t('w12.comp.tabInstances');
    tabs.appendChild(this._tabLib);
    tabs.appendChild(this._tabInst);

    const actions = el('div', 'fm-w12-lib-header-actions');
    this._saveNameInput = el('input', 'fm-w12-lib-input', {
      id: 'w12-comp-save-name',
      type: 'text',
      placeholder: t('w12.comp.namePlaceholder'),
      'aria-label': t('w12.comp.labelSaveName'),
    });
    this._saveSelBtn = el('button', 'fm-w12-btn fm-w12-btn-primary', { id: 'w12-comp-save-sel-btn', type: 'button' });
    this._saveSelBtn.textContent = t('w12.comp.saveSelBtn');
    this._closeBtn = el('button', 'fm-w12-btn', { id: 'w12-comp-close-btn', type: 'button', 'aria-label': t('w12.comp.close') });
    this._closeBtn.textContent = '×';
    actions.appendChild(this._saveNameInput);
    actions.appendChild(this._saveSelBtn);
    actions.appendChild(this._closeBtn);

    header.appendChild(this._titleEl);
    header.appendChild(tabs);
    header.appendChild(actions);

    this._toolbar = el('div', 'fm-w12-lib-toolbar');
    this._searchInput = el('input', 'fm-w12-lib-input', {
      id: 'w12-comp-search',
      type: 'search',
      placeholder: t('w12.comp.searchPlaceholder'),
      'aria-label': t('w12.comp.labelSearch'),
    });
    this._scopeSelect = el('select', 'fm-w12-lib-select', { id: 'w12-comp-scope', 'aria-label': t('w12.comp.labelScope') });
    this._populateScopes();
    this._toolbar.appendChild(this._searchInput);
    this._toolbar.appendChild(this._scopeSelect);

    this._libBody = el('div', 'fm-w12-lib-split', { id: 'w12-comp-lib-body' });
    this._gridEl = el('div', 'fm-w12-comp-grid', { id: 'w12-comp-grid' });
    this._inspEl = el('div', 'fm-w12-lib-inspector', { id: 'w12-comp-inspector' });
    this._libBody.appendChild(this._gridEl);
    this._libBody.appendChild(this._inspEl);

    this._instBody = el('div', 'fm-w12-lib-audit-body', { id: 'w12-comp-instances-body', hidden: true });

    this._dialog.appendChild(header);
    this._dialog.appendChild(this._toolbar);
    this._dialog.appendChild(this._libBody);
    this._dialog.appendChild(this._instBody);
    this._backdrop.appendChild(this._dialog);
    document.body.appendChild(this._backdrop);
  }

  _populateScopes() {
    this._scopeSelect.textContent = '';
    for (const [val, key] of [['all', 'w12.comp.scopeAll'], ['builtin', 'w12.comp.scopeBuiltin'], ['project', 'w12.comp.scopeProject'], ['personal', 'w12.comp.scopePersonal']]) {
      const o = el('option', '', { value: val });
      o.textContent = t(key);
      this._scopeSelect.appendChild(o);
    }
    this._scopeSelect.value = this._scopeFilter;
  }

  _registerPanel() {
    if (!this.panelRegistry || this.panelRegistry.get('w12-component-library')) return;
    this.panelRegistry.register({
      id: 'w12-component-library',
      slot: 'stage-overlay',
      labelKey: 'w12.comp.title',
      order: 93,
      element: this._backdrop,
    });
  }

  _bindEvents() {
    const sig = this._ac.signal;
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

    this._tabLib.addEventListener('click', () => this._setTab('library'), { signal: sig });
    this._tabInst.addEventListener('click', () => this._setTab('instances'), { signal: sig });
    this._searchInput.addEventListener('input', () => {
      this._query = this._searchInput.value;
      this.refresh();
    }, { signal: sig });
    this._scopeSelect.addEventListener('change', () => {
      this._scopeFilter = this._scopeSelect.value;
      this.refresh();
    }, { signal: sig });
    this._saveSelBtn.addEventListener('click', () => this.saveSelectionAsComponent(), { signal: sig });
  }

  _scopeQuery() {
    const pid = this.getActiveProjectId?.();
    return pid ? `projectId=${encodeURIComponent(pid)}` : '';
  }

  async _fetchJson(url, opts = {}) {
    const res = await fetch(url, {
      ...opts,
      headers: { ...this.buildHeaders(), ...(opts.headers || {}) },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  _setTab(tab) {
    this._activeTab = tab === 'instances' ? 'instances' : 'library';
    const isLib = this._activeTab === 'library';
    this._tabLib.classList.toggle('is-active', isLib);
    this._tabLib.setAttribute('aria-selected', String(isLib));
    this._tabInst.classList.toggle('is-active', !isLib);
    this._tabInst.setAttribute('aria-selected', String(!isLib));
    this._libBody.hidden = !isLib;
    this._toolbar.hidden = !isLib;
    this._instBody.hidden = isLib;
    if (!isLib) this._renderInstances();
  }

  async open({ restoreFocusEl = null } = {}) {
    this._restoreFocusEl = restoreFocusEl || document.activeElement;
    this._isOpen = true;
    this._backdrop.hidden = false;
    await this.refresh();
    this._searchInput.focus();
  }

  close() {
    if (!this._isOpen) return;
    this._isOpen = false;
    this._backdrop.hidden = true;
    if (this._restoreFocusEl && typeof this._restoreFocusEl.focus === 'function') {
      this._restoreFocusEl.focus();
    }
  }

  async refresh() {
    const params = new URLSearchParams();
    const pid = this.getActiveProjectId?.();
    if (pid) params.set('projectId', pid);
    if (this._scopeFilter !== 'all') params.set('scope', this._scopeFilter);
    if (this._query.trim()) params.set('q', this._query.trim());
    try {
      const data = await this._fetchJson(`/api/components?${params.toString()}`);
      this._components = Array.isArray(data.components) ? data.components : [];
      if (!this._selectedId && this._components.length > 0) this._selectedId = this._components[0].id;
      this._renderGrid();
      this._renderInspector();
      if (this._activeTab === 'instances') this._renderInstances();
    } catch (err) {
      this.onStatus(err.message, 'error');
    }
  }

  async saveSelectionAsComponent() {
    const snap = this.getSelectedNodeSnapshot?.();
    const name = nfc(this._saveNameInput.value || snap?.id || 'Custom Component').trim();
    const rootSpec = snap && typeof snap === 'object'
      ? snap
      : { kind: 'text', text: name, fontSize: 40, color: '#F5F5F7', x: 0, y: 0, enterAt: 0 };
    try {
      const q = this._scopeQuery();
      const data = await this._fetchJson(`/api/components${q ? `?${q}` : ''}`, {
        method: 'POST',
        body: JSON.stringify({
          name,
          category: 'custom',
          scope: 'project',
          tags: ['saved'],
          rootSpec,
        }),
      });
      this._saveNameInput.value = '';
      this._selectedId = data.component.id;
      this.onStatus(t('w12.comp.savedOk', { name: data.component.name }), 'info');
      await this.refresh();
      return data.component;
    } catch (err) {
      this.onStatus(err.message, 'error');
      return null;
    }
  }

  _renderGrid() {
    this._gridEl.textContent = '';
    if (this._components.length === 0) {
      const empty = el('div', 'fm-w12-lib-empty');
      empty.textContent = t('w12.comp.empty');
      this._gridEl.appendChild(empty);
      return;
    }
    for (const comp of this._components) {
      const card = el('button', 'fm-w12-comp-card', {
        type: 'button',
        'data-w12-comp-id': comp.id,
        'data-w12-comp-scope': comp.scope,
      });
      if (comp.id === this._selectedId) card.classList.add('is-selected');
      card.appendChild(buildThumbnailSvg(comp.thumbnailKind));
      const nm = el('div', 'fm-w12-asset-card-name');
      nm.textContent = nfc(comp.name);
      const sub = el('div', 'fm-w12-asset-card-sub');
      sub.textContent = `${comp.scope} · v${comp.version}`;
      card.appendChild(nm);
      card.appendChild(sub);
      card.addEventListener('click', () => {
        this._selectedId = comp.id;
        this._renderGrid();
        this._renderInspector();
      });
      this._gridEl.appendChild(card);
    }
  }

  _renderInspector() {
    this._inspEl.textContent = '';
    const comp = this._components.find((c) => c.id === this._selectedId);
    if (!comp) return;

    const head = el('div', 'fm-w12-lib-insp-name');
    head.textContent = `${nfc(comp.name)} (v${comp.version})`;
    this._inspEl.appendChild(head);

    if (comp.description) {
      const desc = el('div', 'fm-w12-lib-hint');
      desc.textContent = nfc(comp.description);
      this._inspEl.appendChild(desc);
    }

    // Variant selector
    const varLabel = el('label', 'fm-w12-lib-label', { for: 'w12-comp-variant-select' });
    varLabel.textContent = t('w12.comp.variantLabel');
    const varSelect = el('select', 'fm-w12-lib-select', { id: 'w12-comp-variant-select' });
    const baseOpt = el('option', '', { value: '' });
    baseOpt.textContent = t('w12.comp.defaultVariant');
    varSelect.appendChild(baseOpt);
    for (const v of comp.variants || []) {
      const o = el('option', '', { value: v.id });
      o.textContent = nfc(v.name);
      varSelect.appendChild(o);
    }
    this._inspEl.appendChild(varLabel);
    this._inspEl.appendChild(varSelect);

    // Quick per-instance overrides
    const kind = comp.rootSpec?.kind || 'text';
    const supportsText = kind === 'text' || kind === 'math';
    const supportsColor = kind === 'text' || kind === 'math' || kind === 'character' || kind === 'line' || kind === 'arrow';
    const supportsStroke = kind === 'rect' || kind === 'circle';
    const txtLbl = el('label', 'fm-w12-lib-label', { for: 'w12-comp-ov-text' });
    txtLbl.textContent = t('w12.comp.overrideTextLabel');
    const txtInp = el('input', 'fm-w12-lib-input', {
      id: 'w12-comp-ov-text',
      type: 'text',
      disabled: !supportsText,
      placeholder: supportsText ? nfc(comp.rootSpec?.text || comp.rootSpec?.latex || '') : '',
    });
    const colLbl = el('label', 'fm-w12-lib-label', { for: 'w12-comp-ov-color' });
    colLbl.textContent = t('w12.comp.overrideColorLabel');
    const colInp = el('input', 'fm-w12-lib-input', {
      id: 'w12-comp-ov-color',
      type: 'text',
      disabled: !supportsColor && !supportsStroke,
      placeholder: comp.rootSpec?.color || comp.rootSpec?.stroke || '#F5F5F7',
    });
    const frLbl = el('label', 'fm-w12-lib-label', { for: 'w12-comp-ov-frame' });
    frLbl.textContent = t('w12.comp.overrideFrameLabel');
    const frInp = el('input', 'fm-w12-lib-input', { id: 'w12-comp-ov-frame', type: 'number', min: '0', step: '0.1', value: String(comp.rootSpec?.enterAt ?? 0) });

    this._inspEl.appendChild(txtLbl);
    this._inspEl.appendChild(txtInp);
    this._inspEl.appendChild(colLbl);
    this._inspEl.appendChild(colInp);
    this._inspEl.appendChild(frLbl);
    this._inspEl.appendChild(frInp);

    const actions = el('div', 'fm-w12-lib-actions');
    const insertBtn = el('button', 'fm-w12-btn fm-w12-btn-primary', { id: 'w12-comp-insert-btn', type: 'button' });
    insertBtn.textContent = t('w12.comp.insertBtn');
    insertBtn.addEventListener('click', async () => {
      const overrides = {};
      if (supportsText && txtInp.value.trim()) {
        if (kind === 'math') overrides.latex = txtInp.value.trim();
        else overrides.text = txtInp.value.trim();
      }
      if (colInp.value.trim()) {
        if (supportsStroke) overrides.stroke = colInp.value.trim();
        else if (supportsColor) overrides.color = colInp.value.trim();
      }
      const et = Number(frInp.value);
      if (Number.isFinite(et) && et >= 0) overrides.enterAt = Math.round(et * 1000) / 1000;
      try {
        const q = this._scopeQuery();
        await this._fetchJson(`/api/components/${encodeURIComponent(comp.id)}/insert${q ? `?${q}` : ''}`, {
          method: 'POST',
          body: JSON.stringify({
            scope: comp.scope,
            variantId: varSelect.value || null,
            overrides,
          }),
        });
        await this.onAfterSceneMutation();
        this.onStatus(t('w12.comp.insertedOk', { name: nfc(comp.name) }), 'info');
      } catch (err) {
        this.onStatus(err.message, 'error');
      }
    });
    actions.appendChild(insertBtn);

    const confirmSlot = el('div', '', { id: 'w12-comp-confirm-slot', hidden: true });
    if (comp.scope !== 'builtin') {
      const propBtn = el('button', 'fm-w12-btn', { id: 'w12-comp-propagate-btn', type: 'button' });
      propBtn.textContent = t('w12.comp.propagateBtn');
      propBtn.addEventListener('click', async () => {
        try {
          const q = this._scopeQuery();
          const res = await this._fetchJson(`/api/components/${encodeURIComponent(comp.id)}/propagate${q ? `?${q}` : ''}`, {
            method: 'POST',
            body: JSON.stringify({ scope: comp.scope }),
          });
          await this.onAfterSceneMutation();
          this.onStatus(t('w12.comp.propagatedOk', { count: res.updatedCount || 0 }), 'info');
        } catch (err) {
          this.onStatus(err.message, 'error');
        }
      });
      const delBtn = el('button', 'fm-w12-btn fm-w12-btn-danger', { id: 'w12-comp-delete-btn', type: 'button' });
      delBtn.textContent = t('w12.comp.deleteBtn');
      delBtn.addEventListener('click', () => {
        confirmSlot.textContent = '';
        const bar = el('div', 'fm-w12-inline-confirm', { role: 'alertdialog' });
        const msg = el('span', '');
        msg.textContent = t('w12.comp.confirmDelete', { name: nfc(comp.name) });
        const okBtn = el('button', 'fm-w12-btn fm-w12-btn-danger fm-w12-btn-xs', { id: 'w12-comp-confirm-ok', type: 'button' });
        okBtn.textContent = t('w12.assets.confirmBtn');
        const cancelBtn = el('button', 'fm-w12-btn fm-w12-btn-xs', { id: 'w12-comp-confirm-cancel', type: 'button' });
        cancelBtn.textContent = t('w12.assets.cancelBtn');
        cancelBtn.addEventListener('click', () => {
          confirmSlot.hidden = true;
          confirmSlot.textContent = '';
        });
        okBtn.addEventListener('click', async () => {
          confirmSlot.hidden = true;
          confirmSlot.textContent = '';
          try {
            const q = this._scopeQuery();
            const sep = q ? '&' : '';
            await this._fetchJson(`/api/components/${encodeURIComponent(comp.id)}?scope=${encodeURIComponent(comp.scope)}${sep}${q}`, {
              method: 'DELETE',
            });
            this.onStatus(t('w12.comp.deletedOk', { name: nfc(comp.name) }), 'info');
            this._selectedId = null;
            await this.refresh();
          } catch (err) {
            this.onStatus(err.message, 'error');
          }
        });
        bar.appendChild(msg);
        bar.appendChild(okBtn);
        bar.appendChild(cancelBtn);
        confirmSlot.appendChild(bar);
        confirmSlot.hidden = false;
        cancelBtn.focus();
      });
      actions.appendChild(propBtn);
      actions.appendChild(delBtn);
    }

    this._inspEl.appendChild(actions);
    this._inspEl.appendChild(confirmSlot);
  }

  _renderInstances() {
    this._instBody.textContent = '';
    const instances = this.getLinkedInstances?.() || [];
    if (instances.length === 0) {
      const empty = el('div', 'fm-w12-lib-empty');
      empty.textContent = t('w12.comp.noInstances');
      this._instBody.appendChild(empty);
      return;
    }
    for (const inst of instances) {
      const row = el('div', 'fm-w12-audit-row', { 'data-w12-inst-id': inst.id });
      const ref = inst.meta?.componentRef || {};
      const info = el('span', 'fm-w12-meta-v');
      const ovKeys = Object.keys(ref.localOverrides || {});
      info.textContent = `${inst.id} ← ${ref.componentId} v${ref.version} (${t('w12.comp.overridesPrefix')}: ${ovKeys.join(', ') || t('w12.comp.overridesNone')})`;
      const detachBtn = el('button', 'fm-w12-btn fm-w12-btn-xs', { type: 'button' });
      detachBtn.textContent = t('w12.comp.detachBtn');
      detachBtn.addEventListener('click', async () => {
        try {
          const q = this._scopeQuery();
          await this._fetchJson(`/api/components/detach${q ? `?${q}` : ''}`, {
            method: 'POST',
            body: JSON.stringify({ nodeId: inst.id }),
          });
          await this.onAfterSceneMutation();
          this.onStatus(t('w12.comp.detachedOk', { id: inst.id }), 'info');
          this._renderInstances();
        } catch (err) {
          this.onStatus(err.message, 'error');
        }
      });
      row.appendChild(info);
      row.appendChild(detachBtn);
      this._instBody.appendChild(row);
    }
  }

  handleServerUpdate() {
    if (this._isOpen) this.refresh();
  }

  refreshLanguage() {
    this._titleEl.textContent = t('w12.comp.title');
    this._tabLib.textContent = t('w12.comp.tabLibrary');
    this._tabInst.textContent = t('w12.comp.tabInstances');
    this._saveNameInput.placeholder = t('w12.comp.namePlaceholder');
    this._saveNameInput.setAttribute('aria-label', t('w12.comp.labelSaveName'));
    this._saveSelBtn.textContent = t('w12.comp.saveSelBtn');
    this._searchInput.placeholder = t('w12.comp.searchPlaceholder');
    this._searchInput.setAttribute('aria-label', t('w12.comp.labelSearch'));
    this._scopeSelect.setAttribute('aria-label', t('w12.comp.labelScope'));
    this._closeBtn.setAttribute('aria-label', t('w12.comp.close'));
    this._populateScopes();
    if (this._isOpen) {
      this._renderGrid();
      this._renderInspector();
      if (this._activeTab === 'instances') this._renderInstances();
    }
  }

  dispose() {
    this._ac.abort();
    this._backdrop?.remove();
  }
}

export default ComponentLibraryController;

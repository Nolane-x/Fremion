/**
 * Fremion Studio — Wave 12 System 10: Design System & Style Manager UI (`W12-M5`, `ADR-059`)
 *
 * Pure browser ESM, zero external deps, zero unsafe DOM sinks, deterministic state,
 * zero inline style strings (`style.setProperty` for dynamic swatch color only),
 * strict Vietnamese NFC, zero legacy serif fonts (bundled Be Vietnam Pro / Inter / JetBrains Mono / Newsreader).
 */

import { t, normalizeNfc } from '/i18n.js';
import {
  computeContrastRatio,
  wcagBadge,
  resolveStyle,
  auditStyleConsistency,
} from '/src/studio/w12/sidecars/design-tokens-eval.js';

const BUNDLED_FONT_FAMILIES = Object.freeze([
  'Be Vietnam Pro',
  'Inter',
  'JetBrains Mono',
  'Newsreader',
]);

const HEX_INPUT_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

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

export class DesignSystemPanelController {
  constructor(opts = {}) {
    this.panelRegistry = opts.panelRegistry ?? null;
    this.buildHeaders = opts.buildHeaders ?? (() => ({ 'Content-Type': 'application/json' }));
    this.getStage = opts.getStage ?? (() => null);
    this.getSelectedNodeIds = opts.getSelectedNodeIds ?? (() => []);
    this.onDesignSystemApplied = opts.onDesignSystemApplied ?? (() => {});
    this.onStatus = opts.onStatus ?? (() => {});
    this.getActiveProjectId = opts.getActiveProjectId ?? (() => null);

    this._ac = new AbortController();
    this._isOpen = false;
    this._activeTab = 'palette';
    this._doc = null;
    this._audit = null;
    this._restoreFocusEl = null;

    this._buildModal();
    this._registerPanel();
    this._bindEvents();
  }

  get isOpen() {
    return this._isOpen;
  }

  get designSystem() {
    return this._doc;
  }

  _buildModal() {
    this._backdrop = el('div', 'fm-w12-modal-backdrop', { id: 'w12-ds-backdrop', hidden: true });
    this._dialog = el('div', 'fm-w12-modal fm-w12-lib-modal', {
      id: 'w12-ds-modal',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'w12-ds-title',
    });

    const header = el('div', 'fm-w12-lib-header');
    this._titleEl = el('h2', 'fm-w12-lib-title', { id: 'w12-ds-title' });
    this._titleEl.textContent = t('w12.ds.title');

    const tabs = el('div', 'fm-w12-lib-tabs', { role: 'tablist' });
    this._tabBtns = {};
    for (const [id, key] of [
      ['palette', 'w12.ds.tabPalette'],
      ['type', 'w12.ds.tabType'],
      ['shape', 'w12.ds.tabShape'],
      ['audit', 'w12.ds.tabAudit'],
    ]) {
      const btn = el('button', `fm-w12-lib-tab${id === 'palette' ? ' is-active' : ''}`, {
        id: `w12-ds-tab-${id}`,
        type: 'button',
        role: 'tab',
        'aria-selected': String(id === 'palette'),
      });
      btn.textContent = t(key);
      btn.addEventListener('click', () => this._setTab(id));
      this._tabBtns[id] = btn;
      tabs.appendChild(btn);
    }

    this._closeBtn = el('button', 'fm-w12-btn', { id: 'w12-ds-close-btn', type: 'button', 'aria-label': t('w12.ds.close') });
    this._closeBtn.textContent = '×';

    header.appendChild(this._titleEl);
    header.appendChild(tabs);
    header.appendChild(this._closeBtn);

    this._bodyEl = el('div', 'fm-w12-ds-body', { id: 'w12-ds-body' });

    this._dialog.appendChild(header);
    this._dialog.appendChild(this._bodyEl);
    this._backdrop.appendChild(this._dialog);
    document.body.appendChild(this._backdrop);
  }

  _registerPanel() {
    if (!this.panelRegistry || this.panelRegistry.get('w12-design-system')) return;
    this.panelRegistry.register({
      id: 'w12-design-system',
      slot: 'stage-overlay',
      labelKey: 'w12.ds.title',
      order: 94,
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

  async load() {
    const q = this._scopeQuery();
    try {
      const data = await this._fetchJson(`/api/design-system${q ? `?${q}` : ''}`);
      this._doc = data.designSystem;
      this._audit = data.audit;
      this.onDesignSystemApplied(this._doc);
      if (this._isOpen) this._renderBody();
      return this._doc;
    } catch (err) {
      this.onStatus(err.message, 'error');
      return null;
    }
  }

  async open({ restoreFocusEl = null } = {}) {
    this._restoreFocusEl = restoreFocusEl || document.activeElement;
    this._isOpen = true;
    this._backdrop.hidden = false;
    await this.load();
    this._tabBtns[this._activeTab]?.focus?.();
  }

  close() {
    if (!this._isOpen) return;
    this._isOpen = false;
    this._backdrop.hidden = true;
    if (this._restoreFocusEl && typeof this._restoreFocusEl.focus === 'function') {
      this._restoreFocusEl.focus();
    }
  }

  _setTab(tab) {
    this._activeTab = tab;
    for (const [id, btn] of Object.entries(this._tabBtns)) {
      const active = id === tab;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
    }
    this._renderBody();
  }

  _renderBody() {
    this._bodyEl.textContent = '';
    if (!this._doc) return;
    if (this._activeTab === 'palette') this._renderPaletteTab();
    else if (this._activeTab === 'type') this._renderTypographyTab();
    else if (this._activeTab === 'shape') this._renderShapeTab();
    else this._renderAuditTab();
  }

  _renderPaletteTab() {
    const doc = this._doc;
    const themeRow = el('div', 'fm-w12-ds-theme-bar');
    const lbl = el('label', 'fm-w12-lib-label', { for: 'w12-ds-theme-select' });
    lbl.textContent = t('w12.ds.themeLabel');
    const themeSel = el('select', 'fm-w12-lib-select', { id: 'w12-ds-theme-select' });
    for (const th of doc.themes || []) {
      const o = el('option', '', { value: th.id });
      o.textContent = `${nfc(th.name)}${th.builtIn ? '' : ' *'}`;
      themeSel.appendChild(o);
    }
    themeSel.value = doc.activeThemeId;

    const actBtn = el('button', 'fm-w12-btn fm-w12-btn-primary', { id: 'w12-ds-activate-theme-btn', type: 'button' });
    actBtn.textContent = t('w12.ds.activateThemeBtn');
    actBtn.addEventListener('click', async () => {
      try {
        const q = this._scopeQuery();
        const data = await this._fetchJson(`/api/design-system/themes/${encodeURIComponent(themeSel.value)}/activate${q ? `?${q}` : ''}`, {
          method: 'POST',
          body: JSON.stringify({}),
        });
        this._doc = data.designSystem;
        this._audit = data.audit;
        this.onDesignSystemApplied(this._doc);
        this.onStatus(t('w12.ds.themeSavedOk'), 'info');
        this._renderBody();
      } catch (err) {
        this.onStatus(err.message, 'error');
      }
    });

    const newThemeInp = el('input', 'fm-w12-lib-input', {
      id: 'w12-ds-new-theme-name',
      type: 'text',
      placeholder: t('w12.ds.newThemePlaceholder'),
      'aria-label': t('w12.ds.labelThemeName'),
    });
    const createBtn = el('button', 'fm-w12-btn', { id: 'w12-ds-create-theme-btn', type: 'button' });
    createBtn.textContent = t('w12.ds.createThemeBtn');
    createBtn.addEventListener('click', async () => {
      const name = nfc(newThemeInp.value).trim();
      if (!name) return;
      try {
        const q = this._scopeQuery();
        const data = await this._fetchJson(`/api/design-system/themes${q ? `?${q}` : ''}`, {
          method: 'POST',
          body: JSON.stringify({ name, activate: true }),
        });
        this._doc = data.designSystem;
        this._audit = data.audit || this._audit;
        this.onDesignSystemApplied(this._doc);
        this.onStatus(t('w12.ds.themeSavedOk'), 'info');
        this._renderBody();
      } catch (err) {
        this.onStatus(err.message, 'error');
      }
    });

    themeRow.appendChild(lbl);
    themeRow.appendChild(themeSel);
    themeRow.appendChild(actBtn);
    themeRow.appendChild(newThemeInp);
    themeRow.appendChild(createBtn);
    if (this._audit && Array.isArray(this._audit.warnings) && this._audit.warnings.length > 0) {
      const badgeEl = el('span', 'fm-w12-audit-badge', { id: 'w12-ds-audit-badge' });
      badgeEl.textContent = t('w12.ds.warningsCount', { count: this._audit.warnings.length });
      themeRow.appendChild(badgeEl);
    }
    this._bodyEl.appendChild(themeRow);

    const grid = el('div', 'fm-w12-swatch-grid');
    for (const [tokenKey, hex] of Object.entries(doc.palette || {})) {
      const card = el('div', 'fm-w12-swatch-card', { 'data-w12-token-key': tokenKey });
      const chip = el('div', 'fm-w12-swatch-chip');
      chip.style.setProperty('--swatch-color', hex);
      const info = el('div', 'fm-w12-swatch-info');
      const keyEl = el('div', 'fm-w12-swatch-key');
      keyEl.textContent = `$${tokenKey}`;
      const ratio = computeContrastRatio(hex, doc.palette.bg);
      const structuralLabel = tokenKey === 'bg' ? 'BG' : (tokenKey === 'surface' ? 'SURFACE' : (tokenKey === 'border' ? 'BORDER' : null));
      const badge = structuralLabel || wcagBadge(ratio);
      const contrastEl = el('div', 'fm-w12-swatch-contrast');
      contrastEl.textContent = structuralLabel ? `${hex} · ${structuralLabel}` : `${ratio}:1 · ${badge}`;
      const errEl = el('div', 'fm-w12-inline-error', { hidden: true });
      const input = el('input', 'fm-w12-lib-input fm-w12-swatch-input', {
        type: 'text',
        value: hex,
        'data-w12-token-input': tokenKey,
        'aria-label': t('w12.ds.labelTokenHex', { token: `$${tokenKey}` }),
      });
      input.addEventListener('change', async () => {
        const candidate = input.value.trim();
        if (!HEX_INPUT_RE.test(candidate)) {
          input.classList.add('is-invalid');
          input.setAttribute('aria-invalid', 'true');
          errEl.textContent = t('w12.ds.invalidHex');
          errEl.hidden = false;
          this.onStatus(t('w12.ds.invalidHex'), 'error');
          return;
        }
        input.classList.remove('is-invalid');
        input.removeAttribute('aria-invalid');
        errEl.hidden = true;
        try {
          const q = this._scopeQuery();
          const data = await this._fetchJson(`/api/design-system${q ? `?${q}` : ''}`, {
            method: 'PATCH',
            body: JSON.stringify({ palette: { [tokenKey]: candidate } }),
          });
          this._doc = data.designSystem;
          this._audit = data.audit;
          this.onDesignSystemApplied(this._doc);
          this.onStatus(
            data.forkedTheme ? t('w12.ds.themeForkedOk') : t('w12.ds.tokenUpdatedOk', { token: `$${tokenKey}` }),
            'info',
          );
          this._renderBody();
        } catch (err) {
          input.classList.add('is-invalid');
          input.setAttribute('aria-invalid', 'true');
          errEl.textContent = err.message;
          errEl.hidden = false;
          input.value = hex;
          this.onStatus(err.message, 'error');
        }
      });
      info.appendChild(keyEl);
      info.appendChild(contrastEl);
      info.appendChild(input);
      info.appendChild(errEl);
      card.appendChild(chip);
      card.appendChild(info);
      grid.appendChild(card);
    }
    this._bodyEl.appendChild(grid);
  }

  _renderTypographyTab() {
    const doc = this._doc;
    const list = el('div', 'fm-w12-style-list');
    for (const styleId of Object.keys(doc.textStyles || {})) {
      const resolved = resolveStyle(doc, styleId, 'text');
      const card = el('div', 'fm-w12-style-card', { 'data-w12-text-style': styleId });
      const specimen = el('div', 'fm-w12-type-specimen');
      specimen.textContent = t('w12.ds.specimenText', { style: styleId });
      specimen.style.setProperty('--spec-font', resolved.fontFamily || 'Be Vietnam Pro');
      specimen.style.setProperty('--spec-color', resolved.color || '#F5F5F7');

      const controls = el('div', 'fm-w12-style-controls');
      const fontSel = el('select', 'fm-w12-lib-select', { 'aria-label': t('w12.ds.labelFont', { style: styleId }) });
      for (const fam of BUNDLED_FONT_FAMILIES) {
        const o = el('option', '', { value: fam });
        o.textContent = fam;
        fontSel.appendChild(o);
      }
      if (resolved.fontFamily) fontSel.value = resolved.fontFamily;
      const sizeInp = el('input', 'fm-w12-lib-input fm-w12-num-input', {
        type: 'number',
        min: '8',
        max: '240',
        value: String(resolved.fontSize || 24),
        'aria-label': t('w12.ds.labelFontSize', { style: styleId }),
      });
      const saveBtn = el('button', 'fm-w12-btn fm-w12-btn-xs', { type: 'button' });
      saveBtn.textContent = t('w12.ds.saveStyleBtn');
      saveBtn.addEventListener('click', async () => {
        try {
          const q = this._scopeQuery();
          const data = await this._fetchJson(`/api/design-system${q ? `?${q}` : ''}`, {
            method: 'PATCH',
            body: JSON.stringify({
              textStyles: { [styleId]: { fontFamily: fontSel.value, fontSize: Number(sizeInp.value) } },
            }),
          });
          this._doc = data.designSystem;
          this.onDesignSystemApplied(this._doc);
          this.onStatus(t('w12.ds.styleSavedOk', { style: styleId }), 'info');
          this._renderBody();
        } catch (err) {
          this.onStatus(err.message, 'error');
        }
      });

      const applyBtn = el('button', 'fm-w12-btn fm-w12-btn-primary fm-w12-btn-xs', { type: 'button', 'data-w12-apply-text-style': styleId });
      applyBtn.textContent = t('w12.ds.applySelBtn');
      applyBtn.addEventListener('click', () => this.applyStyleToSelection(styleId, 'text'));

      controls.appendChild(fontSel);
      controls.appendChild(sizeInp);
      controls.appendChild(saveBtn);
      controls.appendChild(applyBtn);
      card.appendChild(specimen);
      card.appendChild(controls);
      list.appendChild(card);
    }
    this._bodyEl.appendChild(list);
  }

  _renderShapeTab() {
    const doc = this._doc;
    const list = el('div', 'fm-w12-style-list');
    for (const styleId of Object.keys(doc.shapeStyles || {})) {
      const resolved = resolveStyle(doc, styleId, 'shape');
      const card = el('div', 'fm-w12-style-card', { 'data-w12-shape-style': styleId });
      const preview = el('div', 'fm-w12-shape-preview');
      preview.style.setProperty('--shape-fill', resolved.fill || 'transparent');
      preview.style.setProperty('--shape-stroke', resolved.stroke || '#27272A');
      preview.textContent = styleId;

      const controls = el('div', 'fm-w12-style-controls');
      const swInp = el('input', 'fm-w12-lib-input fm-w12-num-input', {
        type: 'number',
        min: '0',
        max: '20',
        step: '0.5',
        value: String(resolved.strokeWidth ?? 1.5),
        'aria-label': t('w12.ds.labelStrokeWidth', { style: styleId }),
      });
      const applyBtn = el('button', 'fm-w12-btn fm-w12-btn-primary fm-w12-btn-xs', { type: 'button', 'data-w12-apply-shape-style': styleId });
      applyBtn.textContent = t('w12.ds.applySelBtn');
      applyBtn.addEventListener('click', () => this.applyStyleToSelection(styleId, 'shape'));
      const saveBtn = el('button', 'fm-w12-btn fm-w12-btn-xs', { type: 'button' });
      saveBtn.textContent = t('w12.ds.saveStyleBtn');
      saveBtn.addEventListener('click', async () => {
        try {
          const q = this._scopeQuery();
          const data = await this._fetchJson(`/api/design-system${q ? `?${q}` : ''}`, {
            method: 'PATCH',
            body: JSON.stringify({ shapeStyles: { [styleId]: { strokeWidth: Number(swInp.value) } } }),
          });
          this._doc = data.designSystem;
          this.onDesignSystemApplied(this._doc);
          this.onStatus(t('w12.ds.styleSavedOk', { style: styleId }), 'info');
          this._renderBody();
        } catch (err) {
          this.onStatus(err.message, 'error');
        }
      });
      controls.appendChild(swInp);
      controls.appendChild(saveBtn);
      controls.appendChild(applyBtn);
      card.appendChild(preview);
      card.appendChild(controls);
      list.appendChild(card);
    }
    this._bodyEl.appendChild(list);
  }

  _renderAuditTab() {
    const stage = this.getStage?.();
    const report = auditStyleConsistency(stage, this._doc);
    const top = el('div', 'fm-w12-audit-summary');
    top.textContent = t('w12.ds.accentCount', { count: report.accentHueCount });
    this._bodyEl.appendChild(top);

    if (report.issues.length === 0) {
      const clean = el('div', 'fm-w12-lib-empty');
      clean.textContent = t('w12.ds.auditClean');
      this._bodyEl.appendChild(clean);
      return;
    }
    for (const issue of report.issues) {
      const row = el('div', 'fm-w12-audit-row', { 'data-severity': issue.severity });
      const msg = el('span', 'fm-w12-meta-v');
      msg.textContent = issue.message;
      row.appendChild(msg);
      if (issue.nodeId && issue.suggestedStyleId) {
        const fixBtn = el('button', 'fm-w12-btn fm-w12-btn-xs', { type: 'button' });
        fixBtn.textContent = t('w12.ds.applyFixBtn');
        fixBtn.addEventListener('click', async () => {
          try {
            const kind = issue.kind === 'shape' ? 'shape' : 'text';
            await this.bindNodes([issue.nodeId], issue.suggestedStyleId, kind);
            this._renderBody();
          } catch (err) {
            this.onStatus(err.message, 'error');
          }
        });
        row.appendChild(fixBtn);
      }
      this._bodyEl.appendChild(row);
    }
  }

  async bindNodes(nodeIds, styleId, kind) {
    const q = this._scopeQuery();
    const data = await this._fetchJson(`/api/design-system/bind${q ? `?${q}` : ''}`, {
      method: 'POST',
      body: JSON.stringify({ nodeIds, styleId, kind }),
    });
    this._doc = data.designSystem;
    this.onDesignSystemApplied(this._doc);
    this.onStatus(t('w12.ds.appliedOk', { style: styleId, count: data.boundCount }), 'info');
    return data;
  }

  async applyStyleToSelection(styleId, kind) {
    const ids = this.getSelectedNodeIds?.() || [];
    if (ids.length === 0) {
      this.onStatus(t('w12.ds.noNodeSelected'), 'warning');
      return null;
    }
    return this.bindNodes(ids, styleId, kind);
  }

  handleServerUpdate() {
    this.load();
  }

  refreshLanguage() {
    this._titleEl.textContent = t('w12.ds.title');
    this._closeBtn.setAttribute('aria-label', t('w12.ds.close'));
    const keys = { palette: 'w12.ds.tabPalette', type: 'w12.ds.tabType', shape: 'w12.ds.tabShape', audit: 'w12.ds.tabAudit' };
    for (const [id, btn] of Object.entries(this._tabBtns)) {
      btn.textContent = t(keys[id]);
    }
    if (this._isOpen) this._renderBody();
  }

  dispose() {
    this._ac.abort();
    this._backdrop?.remove();
  }
}

export default DesignSystemPanelController;

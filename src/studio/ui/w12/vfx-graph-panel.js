/**
 * Fremion Studio — Wave 13 VFX Compositor & Procedural Graph Panel (`W13-M8` / `ADR-074`)
 *
 * Mounts cleanly inside the existing Right Dock (`#inspector-panel`) using the shipped
 * `StudioPanelRegistry` `'right-dock'` slot (zero new slot types, zero topbar bloat).
 * Accessible from Left Utility Rail button `#w13-vfx-graph-rail-btn` and `Ctrl+K` Command Palette.
 *
 * Constitutional invariants:
 * - Pure browser-safe ESM, zero `node:*`, zero `Math.random`/`Date.now`/`performance.now`.
 * - Zero `innerHTML`, zero inline `style=`, zero external URLs, offline Vietnamese font stacks only.
 * - Strict `.normalize('NFC')`, 1:1 VI/EN i18n parity, `>= 11px` font, `#8F8F98+` contrast.
 * - Optimistic concurrency (`If-Match: "<seq>"`) + CSRF headers on all mutating calls.
 */

import { t, normalizeNfc } from '/i18n.js';
import {
  COMPOSITOR_BLEND_MODES,
  MATTE_MODES,
} from '/src/primitives/compositor-pipeline.js';
import {
  createDefaultCompositorSidecar,
  COMPOSITOR_SCHEMA,
} from '/src/studio/w12/sidecars/compositor-sidecar.js';
import {
  createDefaultGraphSidecar,
  GRAPH_SCHEMA,
  evaluateGraphSidecarAtFrame,
} from '/src/studio/w12/sidecars/graph-sidecar.js';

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

function deepClone(val) {
  return JSON.parse(JSON.stringify(val));
}

function round3(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  const r = Math.round(n * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
}

function clampFinite(raw, min, max, fallback) {
  if (raw === '' || raw === null || raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export class VfxGraphPanelController {
  constructor(opts = {}) {
    this.panelRegistry = opts.panelRegistry ?? null;
    this.buildHeaders = opts.buildHeaders ?? (() => ({ 'Content-Type': 'application/json' }));
    this.getStage = opts.getStage ?? (() => null);
    this.getCurrentFrame = opts.getCurrentFrame ?? (() => 0);
    this.onBeforeOpen = typeof opts.onBeforeOpen === 'function' ? opts.onBeforeOpen : null;
    this.onClose = typeof opts.onClose === 'function' ? opts.onClose : null;
    this.onChanged = typeof opts.onChanged === 'function' ? opts.onChanged : null;
    this.onStatus = opts.onStatus ?? (() => {});
    this.mountHost = opts.mountHost ?? document.getElementById('inspector-panel');
    this.railBtn = opts.railBtn ?? document.getElementById('w13-vfx-graph-rail-btn');

    this._ac = new AbortController();
    this._isOpen = false;
    this._activeTab = 'compositor';
    this._compDoc = createDefaultCompositorSidecar(0);
    this._compDraft = deepClone(this._compDoc);
    this._compDirty = false;
    this._compRemoteDoc = null;
    this._compConflict = false;
    this._compLoadFailed = false;
    this._compErrorInfo = null;
    this._graphDoc = createDefaultGraphSidecar(0);
    this._graphDraft = deepClone(this._graphDoc);
    this._graphDirty = false;
    this._graphRemoteDoc = null;
    this._graphConflict = false;
    this._graphLoadFailed = false;
    this._graphErrorInfo = null;
    this._assetText = '';
    this._assetResultInfo = null;
    this._statusInfo = null;
    this._statusSeverity = 'info';
    this._compLoadSeq = 0;
    this._graphLoadSeq = 0;

    this._panelEl = null;
    this._buildDom();
    this._registerPanel();
    this._bindEvents();
  }

  get isOpen() {
    return this._isOpen;
  }

  get activeTab() {
    return this._activeTab;
  }

  getCompositorDoc() {
    return this._compDoc;
  }

  getGraphDoc() {
    return this._graphDoc;
  }

  _buildDom() {
    if (!this.mountHost) return;
    const panel = el('section', 'fm-dock-panel fm-w13-vfx-panel', {
      id: 'w13-vfx-graph-panel',
      role: 'region',
      'aria-label': t('w13.vfx.panelAria'),
      hidden: true,
    });

    const header = el('div', 'fm-w13-vfx-header');
    const titleWrap = el('div', 'fm-w13-vfx-title-wrap');
    this._titleEl = el('span', 'fm-w13-vfx-title', { text: t('w13.vfx.title') });
    this._dirtyBadgeEl = el('span', 'fm-w13-vfx-dirty-badge', {
      id: 'w13-vfx-dirty-badge',
      text: t('w13.vfx.dirty'),
      hidden: true,
    });
    titleWrap.appendChild(this._titleEl);
    titleWrap.appendChild(this._dirtyBadgeEl);

    this._closeBtn = el('button', 'fm-btn fm-btn-xs', {
      id: 'w13-vfx-close-btn',
      type: 'button',
      'aria-label': t('w13.vfx.close'),
      title: t('w13.vfx.close'),
      text: '×',
    });
    header.appendChild(titleWrap);
    header.appendChild(this._closeBtn);

    const tabs = el('div', 'fm-w13-vfx-tabs', {
      role: 'tablist',
      'aria-label': t('w13.vfx.tabsAria'),
    });
    this._tabsEl = tabs;
    this._tabCompBtn = el('button', 'fm-w13-vfx-tab is-active', {
      id: 'w13-vfx-tab-compositor',
      type: 'button',
      role: 'tab',
      'aria-selected': 'true',
      'aria-controls': 'w13-vfx-pane-compositor',
      tabindex: '0',
      text: t('w13.vfx.tabCompositor'),
    });
    this._tabGraphBtn = el('button', 'fm-w13-vfx-tab', {
      id: 'w13-vfx-tab-graph',
      type: 'button',
      role: 'tab',
      'aria-selected': 'false',
      'aria-controls': 'w13-vfx-pane-graph',
      tabindex: '-1',
      text: t('w13.vfx.tabGraph'),
    });
    tabs.appendChild(this._tabCompBtn);
    tabs.appendChild(this._tabGraphBtn);

    this._statusEl = el('div', 'fm-w13-vfx-status', {
      id: 'w13-vfx-status',
      role: 'status',
      'aria-live': 'polite',
      hidden: true,
    });

    this._compPaneEl = el('div', 'fm-w13-vfx-pane', {
      id: 'w13-vfx-pane-compositor',
      role: 'tabpanel',
      'aria-labelledby': 'w13-vfx-tab-compositor',
    });
    this._graphPaneEl = el('div', 'fm-w13-vfx-pane', {
      id: 'w13-vfx-pane-graph',
      role: 'tabpanel',
      'aria-labelledby': 'w13-vfx-tab-graph',
      hidden: true,
    });

    panel.appendChild(header);
    panel.appendChild(tabs);
    panel.appendChild(this._statusEl);
    panel.appendChild(this._compPaneEl);
    panel.appendChild(this._graphPaneEl);
    this.mountHost.appendChild(panel);
    this._panelEl = panel;
    this._renderAll();
  }

  _registerPanel() {
    if (!this.panelRegistry || typeof this.panelRegistry.register !== 'function' || !this._panelEl) {
      return;
    }
    if (this.panelRegistry.get('w13-vfx-graph-dock')) return;
    this.panelRegistry.register({
      id: 'w13-vfx-graph-dock',
      slot: 'right-dock',
      labelKey: 'w13.vfx.title',
      order: 40,
      element: this._panelEl,
      tabButton: this.railBtn ?? null,
    });
  }

  _bindEvents() {
    const sig = { signal: this._ac.signal };
    this.railBtn?.addEventListener('click', () => this.toggle(), sig);
    this._closeBtn?.addEventListener('click', () => this.close({ restoreFocus: true }), sig);
    this._tabCompBtn?.addEventListener('click', () => this.setTab('compositor'), sig);
    this._tabGraphBtn?.addEventListener('click', () => this.setTab('graph'), sig);
    this._tabsEl?.addEventListener('keydown', (ev) => {
      if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') {
        ev.preventDefault();
        const next = this._activeTab === 'compositor' ? 'graph' : 'compositor';
        this.setTab(next);
        (next === 'compositor' ? this._tabCompBtn : this._tabGraphBtn)?.focus?.();
      } else if (ev.key === 'Home') {
        ev.preventDefault();
        this.setTab('compositor');
        this._tabCompBtn?.focus?.();
      } else if (ev.key === 'End') {
        ev.preventDefault();
        this.setTab('graph');
        this._tabGraphBtn?.focus?.();
      }
    }, sig);
    this._panelEl?.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        this.close({ restoreFocus: true });
      }
    }, sig);
  }

  _resolveText(info) {
    if (!info) return '';
    if (typeof info === 'string') return nfc(info);
    if (Array.isArray(info.items)) {
      return info.items.map((item) => this._resolveText(item)).filter(Boolean).join(' · ');
    }
    if (info.key) return nfc(t(info.key, info.params || {}));
    return nfc(info.raw || '');
  }

  _captureFocusId() {
    const active = document.activeElement;
    if (!active || !this._panelEl?.contains(active)) return null;
    return active.dataset?.focusKey || active.id || null;
  }

  _restoreFocusId(focusKey) {
    if (!focusKey || !this._panelEl) return;
    const byId = document.getElementById(focusKey);
    if (byId && this._panelEl.contains(byId) && !byId.disabled) {
      byId.focus?.();
      return;
    }
    const candidates = this._panelEl.querySelectorAll('[data-focus-key]');
    for (const node of candidates) {
      if (node.dataset.focusKey === focusKey && !node.disabled) {
        node.focus?.();
        return;
      }
    }
  }

  _renderTabWithFocus(renderFn) {
    const focusKey = this._captureFocusId();
    renderFn();
    this._restoreFocusId(focusKey);
  }

  _setInlineStatus(msgOrInfo, severity = 'info') {
    if (!msgOrInfo) {
      this._statusInfo = null;
    } else if (typeof msgOrInfo === 'string') {
      this._statusInfo = { raw: nfc(msgOrInfo) };
    } else {
      this._statusInfo = msgOrInfo;
    }
    this._statusSeverity = severity;
    const text = this._resolveText(this._statusInfo);
    if (!this._statusEl) return;
    if (!text) {
      this._statusEl.hidden = true;
      this._statusEl.textContent = '';
      return;
    }
    this._statusEl.hidden = false;
    this._statusEl.textContent = text;
    this._statusEl.dataset.severity = severity;
    this.onStatus(text, severity);
  }

  _syncDirtyBadge() {
    const dirty = this._activeTab === 'compositor' ? this._compDirty : this._graphDirty;
    if (this._dirtyBadgeEl) {
      this._dirtyBadgeEl.hidden = !dirty;
      this._dirtyBadgeEl.textContent = t('w13.vfx.dirty');
    }
  }

  _apiHeaders(extra = {}) {
    const base = this.buildHeaders();
    return {
      'Content-Type': 'application/json',
      ...(base && typeof base === 'object' ? base : {}),
      ...extra,
    };
  }

  async load({ forceReload = false, target = null } = {}) {
    const wantComp = !target || target === 'compositor';
    const wantGraph = !target || target === 'graph';
    const compSeq = wantComp ? ++this._compLoadSeq : this._compLoadSeq;
    const graphSeq = wantGraph ? ++this._graphLoadSeq : this._graphLoadSeq;

    const tasks = [];
    tasks.push(wantComp ? fetch('/api/compositor', { cache: 'no-store' }) : Promise.resolve(null));
    tasks.push(wantGraph ? fetch('/api/graph', { cache: 'no-store' }) : Promise.resolve(null));
    const [compRes, graphRes] = await Promise.allSettled(tasks);

    const errors = [];
    let updated = false;

    if (wantComp && compSeq === this._compLoadSeq) {
      if (compRes.status === 'fulfilled' && compRes.value) {
        if (compRes.value.ok) {
          const json = await compRes.value.json().catch(() => null);
          if (json?.compositor) {
            this._compLoadFailed = false;
            if (this._compDirty && !forceReload) {
              if (json.compositor.seq !== this._compDoc.seq) {
                this._compRemoteDoc = deepClone(json.compositor);
                this._compConflict = true;
                this._compErrorInfo = {
                  key: 'w13.vfx.remoteConflict',
                  params: { seq: json.compositor.seq },
                  severity: 'warning',
                };
              }
            } else {
              this._compDoc = deepClone(json.compositor);
              this._compDraft = deepClone(this._compDoc);
              this._compDirty = false;
              this._compRemoteDoc = null;
              this._compConflict = false;
              this._compErrorInfo = null;
            }
            updated = true;
          } else {
            this._compLoadFailed = true;
            const info = {
              key: 'w13.vfx.loadError',
              params: { target: 'compositor', status: compRes.value.status, error: 'Invalid JSON response' },
              severity: 'error',
            };
            this._compErrorInfo = info;
            errors.push(info);
          }
        } else {
          const errJson = await compRes.value.json().catch(() => null);
          this._compLoadFailed = true;
          const info = {
            key: 'w13.vfx.loadError',
            params: {
              target: 'compositor',
              status: compRes.value.status,
              error: errJson?.error || `HTTP ${compRes.value.status}`,
            },
            severity: 'error',
          };
          this._compErrorInfo = info;
          errors.push(info);
        }
      } else if (compRes.status === 'rejected') {
        this._compLoadFailed = true;
        const info = {
          key: 'w13.vfx.loadError',
          params: {
            target: 'compositor',
            status: 0,
            error: compRes.reason?.message || 'Network error',
          },
          severity: 'error',
        };
        this._compErrorInfo = info;
        errors.push(info);
      }
    }

    if (wantGraph && graphSeq === this._graphLoadSeq) {
      if (graphRes.status === 'fulfilled' && graphRes.value) {
        if (graphRes.value.ok) {
          const json = await graphRes.value.json().catch(() => null);
          if (json?.graph) {
            this._graphLoadFailed = false;
            if (this._graphDirty && !forceReload) {
              if (json.graph.seq !== this._graphDoc.seq) {
                this._graphRemoteDoc = deepClone(json.graph);
                this._graphConflict = true;
                this._graphErrorInfo = {
                  key: 'w13.vfx.remoteConflict',
                  params: { seq: json.graph.seq },
                  severity: 'warning',
                };
              }
            } else {
              this._graphDoc = deepClone(json.graph);
              this._graphDraft = deepClone(this._graphDoc);
              this._graphDirty = false;
              this._graphRemoteDoc = null;
              this._graphConflict = false;
              this._graphErrorInfo = null;
            }
            updated = true;
          } else {
            this._graphLoadFailed = true;
            const info = {
              key: 'w13.vfx.loadError',
              params: { target: 'graph', status: graphRes.value.status, error: 'Invalid JSON response' },
              severity: 'error',
            };
            this._graphErrorInfo = info;
            errors.push(info);
          }
        } else {
          const errJson = await graphRes.value.json().catch(() => null);
          this._graphLoadFailed = true;
          const info = {
            key: 'w13.vfx.loadError',
            params: {
              target: 'graph',
              status: graphRes.value.status,
              error: errJson?.error || `HTTP ${graphRes.value.status}`,
            },
            severity: 'error',
          };
          this._graphErrorInfo = info;
          errors.push(info);
        }
      } else if (graphRes.status === 'rejected') {
        this._graphLoadFailed = true;
        const info = {
          key: 'w13.vfx.loadError',
          params: {
            target: 'graph',
            status: 0,
            error: graphRes.reason?.message || 'Network error',
          },
          severity: 'error',
        };
        this._graphErrorInfo = info;
        errors.push(info);
      }
    }

    if (errors.length > 0) {
      this._setInlineStatus({ items: errors }, 'error');
    } else if (forceReload && updated) {
      const remaining = [];
      if (this._compErrorInfo?.severity === 'error') remaining.push(this._compErrorInfo);
      if (this._graphErrorInfo?.severity === 'error') remaining.push(this._graphErrorInfo);
      if (remaining.length > 0) {
        this._setInlineStatus({ items: remaining }, 'error');
      } else {
        this._setInlineStatus('');
      }
    }
    if (wantComp && wantGraph) {
      this._renderTabWithFocus(() => this._renderAll());
    } else if (wantComp) {
      this._renderTabWithFocus(() => this._renderCompositorTab());
      this._syncDirtyBadge();
    } else if (wantGraph) {
      this._renderTabWithFocus(() => this._renderGraphTab());
      this._syncDirtyBadge();
    }
    this.onChanged?.();
  }

  resetForSceneSwitch() {
    this._compLoadSeq += 1;
    this._graphLoadSeq += 1;
    this._compDoc = createDefaultCompositorSidecar(0);
    this._compDraft = deepClone(this._compDoc);
    this._compDirty = false;
    this._compRemoteDoc = null;
    this._compConflict = false;
    this._compLoadFailed = false;
    this._compErrorInfo = null;
    this._graphDoc = createDefaultGraphSidecar(0);
    this._graphDraft = deepClone(this._graphDoc);
    this._graphDirty = false;
    this._graphRemoteDoc = null;
    this._graphConflict = false;
    this._graphLoadFailed = false;
    this._graphErrorInfo = null;
    this._assetText = '';
    this._assetResultInfo = null;
    this._setInlineStatus('');
    this._renderAll();
  }

  handleServerUpdate(target = null) {
    const cleanTarget = target === 'compositor' || target === 'graph' ? target : null;
    this.load({ forceReload: false, target: cleanTarget }).catch(() => {});
  }

  setTab(tab) {
    this._activeTab = tab === 'graph' ? 'graph' : 'compositor';
    const isComp = this._activeTab === 'compositor';
    if (this._tabCompBtn) {
      this._tabCompBtn.classList.toggle('is-active', isComp);
      this._tabCompBtn.setAttribute('aria-selected', String(isComp));
      this._tabCompBtn.setAttribute('tabindex', isComp ? '0' : '-1');
    }
    if (this._tabGraphBtn) {
      this._tabGraphBtn.classList.toggle('is-active', !isComp);
      this._tabGraphBtn.setAttribute('aria-selected', String(!isComp));
      this._tabGraphBtn.setAttribute('tabindex', !isComp ? '0' : '-1');
    }
    if (this._compPaneEl) this._compPaneEl.hidden = !isComp;
    if (this._graphPaneEl) this._graphPaneEl.hidden = isComp;
    this._syncDirtyBadge();
  }

  open(tab = null) {
    if (tab) this.setTab(tab);
    this.onBeforeOpen?.();
    this._isOpen = true;
    if (this._panelEl) this._panelEl.hidden = false;
    this.railBtn?.setAttribute('aria-pressed', 'true');
    this._renderAll();
  }

  hide() {
    this._isOpen = false;
    if (this._panelEl) this._panelEl.hidden = true;
    this.railBtn?.setAttribute('aria-pressed', 'false');
  }

  close({ restoreFocus = false } = {}) {
    this.hide();
    this.onClose?.();
    if (restoreFocus) {
      this.railBtn?.focus?.();
    }
  }

  toggle(tab = null) {
    if (this._isOpen && (!tab || tab === this._activeTab)) {
      this.close({ restoreFocus: true });
    } else {
      this.open(tab);
    }
  }

  refreshLanguage() {
    if (this._panelEl) this._panelEl.setAttribute('aria-label', t('w13.vfx.panelAria'));
    if (this._titleEl) this._titleEl.textContent = t('w13.vfx.title');
    if (this._closeBtn) {
      this._closeBtn.setAttribute('aria-label', t('w13.vfx.close'));
      this._closeBtn.setAttribute('title', t('w13.vfx.close'));
    }
    if (this._tabsEl) this._tabsEl.setAttribute('aria-label', t('w13.vfx.tabsAria'));
    if (this._tabCompBtn) this._tabCompBtn.textContent = t('w13.vfx.tabCompositor');
    if (this._tabGraphBtn) this._tabGraphBtn.textContent = t('w13.vfx.tabGraph');
    if (this._statusInfo && this._statusEl) {
      const text = this._resolveText(this._statusInfo);
      this._statusEl.textContent = text;
      this._statusEl.hidden = !text;
    }
    this._syncDirtyBadge();
    this._renderAll();
  }

  _renderAll() {
    this._renderCompositorTab();
    this._renderGraphTab();
    this._syncDirtyBadge();
  }

  async _saveCompositor() {
    const saveBtn = document.getElementById('w13-comp-save-btn');
    if (saveBtn) saveBtn.disabled = true;
    try {
      const payload = {
        ...deepClone(this._compDraft),
        schema: COMPOSITOR_SCHEMA,
      };
      const res = await fetch('/api/compositor', {
        method: 'PUT',
        headers: this._apiHeaders({ 'If-Match': `"${this._compDoc.seq}"` }),
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        const errText = json?.error || 'Request failed';
        if (res.status === 412) {
          this._compConflict = true;
          this._compErrorInfo = {
            key: 'w13.vfx.conflict412',
            params: { error: errText },
            severity: 'error',
          };
        } else {
          this._compErrorInfo = {
            key: 'w13.vfx.saveError',
            params: { status: res.status, error: errText },
            severity: 'error',
          };
        }
        this._renderCompositorTab();
        this._setInlineStatus(this._compErrorInfo, 'error');
        return false;
      }
      this._compLoadSeq += 1;
      this._compDoc = deepClone(json.compositor);
      this._compDraft = deepClone(this._compDoc);
      this._compDirty = false;
      this._compRemoteDoc = null;
      this._compConflict = false;
      this._compLoadFailed = false;
      this._compErrorInfo = null;
      this._syncDirtyBadge();
      this._renderCompositorTab();
      this._setInlineStatus({ key: 'w13.vfx.compSaved', params: { seq: this._compDoc.seq } }, 'ok');
      this.onChanged?.();
      return true;
    } catch (err) {
      this._compErrorInfo = {
        key: 'w13.vfx.saveError',
        params: { status: 0, error: err?.message || 'Error' },
        severity: 'error',
      };
      this._renderCompositorTab();
      this._setInlineStatus(this._compErrorInfo, 'error');
      return false;
    } finally {
      const btnNow = document.getElementById('w13-comp-save-btn');
      if (btnNow) btnNow.disabled = false;
    }
  }

  async _saveGraph() {
    const saveBtn = document.getElementById('w13-graph-save-btn');
    if (saveBtn) saveBtn.disabled = true;
    try {
      const payload = {
        ...deepClone(this._graphDraft),
        schema: GRAPH_SCHEMA,
      };
      const res = await fetch('/api/graph', {
        method: 'PUT',
        headers: this._apiHeaders({ 'If-Match': `"${this._graphDoc.seq}"` }),
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        const errText = json?.error || `HTTP ${res.status}`;
        if (res.status === 412) {
          this._graphConflict = true;
          this._graphErrorInfo = {
            key: 'w13.vfx.conflict412',
            params: { error: errText },
            severity: 'error',
          };
        } else {
          this._graphErrorInfo = {
            key: 'w13.vfx.saveError',
            params: { status: res.status, error: errText },
            severity: 'error',
          };
        }
        this._renderGraphTab();
        this._setInlineStatus(this._graphErrorInfo, 'error');
        return false;
      }
      this._graphLoadSeq += 1;
      this._graphDoc = deepClone(json.graph);
      this._graphDraft = deepClone(this._graphDoc);
      this._graphDirty = false;
      this._graphRemoteDoc = null;
      this._graphConflict = false;
      this._graphLoadFailed = false;
      this._graphErrorInfo = null;
      this._syncDirtyBadge();
      this._renderGraphTab();
      this._setInlineStatus({ key: 'w13.vfx.graphSaved', params: { seq: this._graphDoc.seq } }, 'ok');
      this.onChanged?.();
      return true;
    } catch (err) {
      this._graphErrorInfo = {
        key: 'w13.vfx.saveError',
        params: { status: 0, error: err?.message || 'Error' },
        severity: 'error',
      };
      this._renderGraphTab();
      this._setInlineStatus(this._graphErrorInfo, 'error');
      return false;
    } finally {
      const btnNow = document.getElementById('w13-graph-save-btn');
      if (btnNow) btnNow.disabled = false;
    }
  }

  async _validateAsset() {
    const btn = document.getElementById('w13-graph-validate-asset-btn');
    if (btn) btn.disabled = true;
    let parsed;
    try {
      parsed = JSON.parse(this._assetText);
    } catch (err) {
      this._assetResultInfo = {
        valid: false,
        key: 'w13.vfx.assetInvalid',
        params: { error: err?.message || 'Invalid JSON' },
      };
      this._renderGraphTab();
      const btnNow = document.getElementById('w13-graph-validate-asset-btn');
      if (btnNow) btnNow.disabled = false;
      return false;
    }
    try {
      const res = await fetch('/api/graph/validate-asset', {
        method: 'POST',
        headers: this._apiHeaders(),
        body: JSON.stringify(parsed),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.valid) {
        this._assetResultInfo = {
          valid: false,
          key: 'w13.vfx.assetInvalid',
          params: { error: json?.error || `HTTP ${res.status}` },
        };
      } else {
        const info = json.asset;
        this._assetResultInfo = {
          valid: true,
          key: 'w13.vfx.assetValid',
          params: {
            id: info.id,
            nodes: info.nodeCount,
            edges: info.edgeCount,
            order: (info.evalOrder || []).join(' → ') || '—',
          },
        };
      }
      this._renderGraphTab();
      return Boolean(json?.valid);
    } catch (err) {
      this._assetResultInfo = {
        valid: false,
        key: 'w13.vfx.assetInvalid',
        params: { error: err?.message || 'Network error' },
      };
      this._renderGraphTab();
      return false;
    } finally {
      const btnNow = document.getElementById('w13-graph-validate-asset-btn');
      if (btnNow) btnNow.disabled = false;
    }
  }

  _renderCompositorTab() {
    if (!this._compPaneEl) return;
    const host = this._compPaneEl;
    clearEl(host);
    const draft = this._compDraft;

    const schemaRow = el('div', 'fm-w13-vfx-row');
    schemaRow.appendChild(el('span', 'fm-w13-vfx-badge', { text: COMPOSITOR_SCHEMA }));
    schemaRow.appendChild(el('span', 'fm-w13-vfx-meta', {
      id: 'w13-comp-seq-label',
      text: this._compLoadFailed ? 'seq ?' : `seq ${this._compDoc.seq}`,
    }));
    host.appendChild(schemaRow);

    const compErrText = this._resolveText(this._compErrorInfo);
    const compErrBanner = el('div', 'fm-w13-vfx-error', {
      id: 'w13-comp-error-banner',
      role: 'alert',
      hidden: !compErrText,
    });
    if (this._compErrorInfo?.severity) {
      compErrBanner.dataset.severity = this._compErrorInfo.severity;
    }
    if (compErrText) {
      compErrBanner.appendChild(el('span', '', { text: compErrText }));
    }
    if (this._compConflict || this._compRemoteDoc) {
      compErrBanner.hidden = false;
      const reloadRow = el('div', 'fm-w13-vfx-conflict-row');
      const reloadBtn = el('button', 'fm-btn fm-btn-xs', {
        id: 'w13-comp-reload-btn',
        type: 'button',
        text: t('w13.vfx.reloadBtn'),
      });
      reloadBtn.addEventListener('click', () => {
        this.load({ forceReload: true, target: 'compositor' }).catch(() => {});
      });
      reloadRow.appendChild(reloadBtn);
      compErrBanner.appendChild(reloadRow);
    }
    host.appendChild(compErrBanner);

    // Enable toggle
    const enableLabel = el('label', 'fm-w13-vfx-check');
    const enableCb = el('input', '', {
      id: 'w13-comp-enabled',
      type: 'checkbox',
    });
    enableCb.checked = Boolean(draft.enabled);
    enableCb.addEventListener('change', () => {
      draft.enabled = enableCb.checked;
      this._compDirty = true;
      this._syncDirtyBadge();
    });
    enableLabel.appendChild(enableCb);
    enableLabel.appendChild(el('span', '', { text: t('w13.vfx.compEnabled') }));
    host.appendChild(enableLabel);

    // Layers section
    const layerSec = el('fieldset', 'fm-w13-vfx-group');
    const layerLegend = el('legend', 'fm-w13-vfx-legend', {
      text: t('w13.vfx.compLayers', { count: draft.layers.length }),
    });
    layerSec.appendChild(layerLegend);

    const layersList = el('div', 'fm-w13-vfx-list', { id: 'w13-comp-layers-list' });
    if (draft.layers.length === 0) {
      layersList.appendChild(el('div', 'fm-w13-vfx-empty', { text: t('w13.vfx.compNoLayers') }));
    } else {
      draft.layers.forEach((layer, idx) => {
        const card = el('div', 'fm-w13-vfx-card');
        const head = el('div', 'fm-w13-vfx-row');
        const cb = el('input', '', {
          type: 'checkbox',
          'aria-label': t('w13.vfx.layerEnabledAria', { name: layer.name || layer.id }),
        });
        cb.checked = layer.enabled !== false;
        cb.addEventListener('change', () => {
          layer.enabled = cb.checked;
          this._compDirty = true;
          this._syncDirtyBadge();
        });
        head.appendChild(cb);
        head.appendChild(el('span', 'fm-w13-vfx-card-title', { text: `${layer.id} (${layer.kind})` }));
        const remBtn = el('button', 'fm-btn fm-btn-xs', {
          type: 'button',
          'aria-label': t('w13.vfx.removeLayerAria', { id: layer.id }),
          text: t('w13.vfx.remove'),
        });
        remBtn.addEventListener('click', () => {
          const removedId = layer.id;
          draft.layers.splice(idx, 1);
          for (const other of draft.layers) {
            if (other.matteLayerId === removedId) {
              other.matteLayerId = '';
              other.matteMode = 'none';
            }
          }
          this._compDirty = true;
          this._syncDirtyBadge();
          this._renderCompositorTab();
          document.getElementById('w13-comp-add-layer-btn')?.focus?.();
        });
        head.appendChild(remBtn);
        card.appendChild(head);

        const masks = Array.isArray(draft.masks) ? draft.masks : [];
        const wouldCreateMatteCycle = (candidateId) => {
          const byId = new Map(draft.layers.map((l) => [l.id, l]));
          const seen = new Set([layer.id]);
          let curr = byId.get(candidateId);
          while (curr) {
            if (seen.has(curr.id)) return true;
            seen.add(curr.id);
            curr = curr.matteLayerId ? byId.get(curr.matteLayerId) : null;
          }
          return false;
        };
        const otherLayers = draft.layers.filter((other) => other.id !== layer.id && !wouldCreateMatteCycle(other.id));
        const hasMatteSources = masks.length > 0 || otherLayers.length > 0;

        const ctrls = el('div', 'fm-w13-vfx-grid3');
        const blendSel = el('select', 'fm-w12-lib-input', {
          'aria-label': t('w13.vfx.blendLabel'),
          'data-focus-key': `blend-${layer.id}`,
        });
        for (const bm of COMPOSITOR_BLEND_MODES) {
          const opt = el('option', '', { value: bm, text: bm });
          if (bm === layer.blendMode) opt.selected = true;
          blendSel.appendChild(opt);
        }
        blendSel.addEventListener('change', () => {
          layer.blendMode = blendSel.value;
          this._compDirty = true;
          this._syncDirtyBadge();
        });

        const matteSel = el('select', 'fm-w12-lib-input', {
          'aria-label': t('w13.vfx.matteLabel'),
          'data-focus-key': `matte-${layer.id}`,
        });
        for (const mm of MATTE_MODES) {
          const opt = el('option', '', {
            value: mm,
            text: mm,
            disabled: mm !== 'none' && !hasMatteSources,
          });
          if (mm === layer.matteMode) opt.selected = true;
          matteSel.appendChild(opt);
        }
        matteSel.addEventListener('change', () => {
          const nextMode = matteSel.value;
          if (nextMode === 'none') {
            layer.matteMode = 'none';
            layer.matteMaskId = '';
            layer.matteLayerId = '';
          } else if (!hasMatteSources) {
            layer.matteMode = 'none';
            layer.matteMaskId = '';
            layer.matteLayerId = '';
          } else {
            layer.matteMode = nextMode;
            if (!layer.matteMaskId && !layer.matteLayerId) {
              if (masks.length > 0) {
                layer.matteMaskId = masks[0].id;
                layer.matteLayerId = '';
              } else if (otherLayers.length > 0) {
                layer.matteLayerId = otherLayers[0].id;
                layer.matteMaskId = '';
              }
            }
          }
          this._compDirty = true;
          this._syncDirtyBadge();
          this._renderTabWithFocus(() => this._renderCompositorTab());
        });

        const opIn = el('input', 'fm-w12-lib-input', {
          type: 'number',
          min: '0',
          max: '1',
          step: '0.05',
          'aria-label': t('w13.vfx.opacityLabel'),
          'data-focus-key': `opacity-${layer.id}`,
          value: String(layer.opacity ?? 1),
        });
        opIn.addEventListener('input', () => {
          if (opIn.value === '' || !Number.isFinite(Number(opIn.value))) return;
          const prev = layer.opacity ?? 1;
          const next = round3(clampFinite(opIn.value, 0, 1, prev));
          if (next !== prev) {
            layer.opacity = next;
            this._compDirty = true;
            this._syncDirtyBadge();
          }
        });

        ctrls.appendChild(blendSel);
        ctrls.appendChild(matteSel);
        ctrls.appendChild(opIn);
        card.appendChild(ctrls);

        if (hasMatteSources) {
          const matteSrcSel = el('select', 'fm-w12-lib-input', {
            'aria-label': t('w13.vfx.matteSourceLabel'),
            'data-focus-key': `matte-src-${layer.id}`,
          });
          matteSrcSel.appendChild(el('option', '', { value: '', text: t('w13.vfx.matteSourceNone') }));
          for (const m of masks) {
            const val = `mask:${m.id}`;
            const opt = el('option', '', { value: val, text: t('w13.vfx.matteMaskOption', { id: m.id }) });
            if (layer.matteMaskId === m.id) opt.selected = true;
            matteSrcSel.appendChild(opt);
          }
          for (const other of otherLayers) {
            const val = `layer:${other.id}`;
            const opt = el('option', '', { value: val, text: t('w13.vfx.matteLayerOption', { id: other.id }) });
            if (layer.matteLayerId === other.id) opt.selected = true;
            matteSrcSel.appendChild(opt);
          }
          matteSrcSel.addEventListener('change', () => {
            const val = matteSrcSel.value;
            if (val.startsWith('mask:')) {
              layer.matteMaskId = val.slice(5);
              layer.matteLayerId = '';
            } else if (val.startsWith('layer:')) {
              layer.matteLayerId = val.slice(6);
              layer.matteMaskId = '';
            } else {
              layer.matteMaskId = '';
              layer.matteLayerId = '';
              layer.matteMode = 'none';
            }
            this._compDirty = true;
            this._syncDirtyBadge();
            this._renderTabWithFocus(() => this._renderCompositorTab());
          });
          card.appendChild(matteSrcSel);
        } else {
          card.appendChild(el('div', 'fm-w13-vfx-empty', { text: t('w13.vfx.matteNoSourcesHint') }));
        }
        layersList.appendChild(card);
      });
    }
    layerSec.appendChild(layersList);

    const addLayerBtn = el('button', 'fm-btn fm-btn-xs', {
      id: 'w13-comp-add-layer-btn',
      type: 'button',
      text: t('w13.vfx.addLayer'),
    });
    addLayerBtn.addEventListener('click', () => {
      let n = draft.layers.length + 1;
      const used = new Set(draft.layers.map((l) => l.id));
      while (used.has(`layer_${n}`)) n += 1;
      draft.layers.push({
        id: `layer_${n}`,
        name: `Layer ${n}`,
        kind: 'stage',
        enabled: true,
        startFrame: 0,
        endFrame: 3600,
        opacity: 1,
        blendMode: 'normal',
        matteMode: 'none',
        matteMaskId: '',
        matteLayerId: '',
        sourceRef: '',
        nodeId: '',
        trackId: '',
        premultiplied: false,
        color: '#060608',
        zIndex: n - 1,
      });
      this._compDirty = true;
      this._syncDirtyBadge();
      this._renderTabWithFocus(() => this._renderCompositorTab());
    });
    layerSec.appendChild(addLayerBtn);
    host.appendChild(layerSec);

    // Color Grade (Lift / Gamma / Gain)
    const gradeSec = el('fieldset', 'fm-w13-vfx-group');
    gradeSec.appendChild(el('legend', 'fm-w13-vfx-legend', { text: t('w13.vfx.gradeLegend') }));
    const gradeEnLbl = el('label', 'fm-w13-vfx-check');
    const gradeEn = el('input', '', { id: 'w13-comp-grade-enabled', type: 'checkbox' });
    gradeEn.checked = draft.colorGrade.enabled !== false;
    gradeEn.addEventListener('change', () => {
      draft.colorGrade.enabled = gradeEn.checked;
      this._compDirty = true;
      this._syncDirtyBadge();
    });
    gradeEnLbl.appendChild(gradeEn);
    gradeEnLbl.appendChild(el('span', '', { text: t('w13.vfx.gradeEnabled') }));
    gradeSec.appendChild(gradeEnLbl);

    for (const [key, labelKey, min, max, step] of [
      ['lift', 'w13.vfx.lift', -1, 1, '0.02'],
      ['gamma', 'w13.vfx.gamma', 0.1, 10, '0.05'],
      ['gain', 'w13.vfx.gain', 0, 10, '0.05'],
    ]) {
      const row = el('div', 'fm-w13-vfx-rgb-row');
      row.appendChild(el('span', 'fm-w13-vfx-lbl', { text: t(labelKey) }));
      const channels = ['R', 'G', 'B'];
      for (let i = 0; i < 3; i += 1) {
        const input = el('input', 'fm-w12-lib-input', {
          id: `w13-comp-${key}-${i}`,
          type: 'number',
          min: String(min),
          max: String(max),
          step,
          'aria-label': `${t(labelKey)} ${channels[i]}`,
          value: String(draft.colorGrade[key][i]),
        });
        input.addEventListener('input', () => {
          if (input.value === '' || !Number.isFinite(Number(input.value))) return;
          const prev = draft.colorGrade[key][i];
          const next = round3(clampFinite(input.value, min, max, prev));
          if (next !== prev) {
            draft.colorGrade[key][i] = next;
            this._compDirty = true;
            this._syncDirtyBadge();
          }
        });
        row.appendChild(input);
      }
      gradeSec.appendChild(row);
    }
    host.appendChild(gradeSec);

    // Halation & Grain
    const fxSec = el('fieldset', 'fm-w13-vfx-group');
    fxSec.appendChild(el('legend', 'fm-w13-vfx-legend', { text: t('w13.vfx.fxLegend') }));

    const halRow = el('div', 'fm-w13-vfx-grid2');
    const halLbl = el('label', 'fm-w13-vfx-check');
    const halCb = el('input', '', { id: 'w13-comp-halation-enabled', type: 'checkbox' });
    halCb.checked = Boolean(draft.halation.enabled);
    halCb.addEventListener('change', () => {
      draft.halation.enabled = halCb.checked;
      this._compDirty = true;
      this._syncDirtyBadge();
    });
    halLbl.appendChild(halCb);
    halLbl.appendChild(el('span', '', { text: t('w13.vfx.halation') }));
    const halIn = el('input', 'fm-w12-lib-input', {
      id: 'w13-comp-halation-intensity',
      type: 'number',
      min: '0',
      max: '4',
      step: '0.05',
      'aria-label': t('w13.vfx.halationIntensity'),
      value: String(draft.halation.intensity),
    });
    halIn.addEventListener('input', () => {
      if (halIn.value === '' || !Number.isFinite(Number(halIn.value))) return;
      const prev = draft.halation.intensity;
      const next = round3(clampFinite(halIn.value, 0, 4, prev));
      if (next !== prev) {
        draft.halation.intensity = next;
        this._compDirty = true;
        this._syncDirtyBadge();
      }
    });
    halRow.appendChild(halLbl);
    halRow.appendChild(halIn);
    fxSec.appendChild(halRow);

    const grRow = el('div', 'fm-w13-vfx-grid2');
    const grLbl = el('label', 'fm-w13-vfx-check');
    const grCb = el('input', '', { id: 'w13-comp-grain-enabled', type: 'checkbox' });
    grCb.checked = Boolean(draft.grain.enabled);
    grCb.addEventListener('change', () => {
      draft.grain.enabled = grCb.checked;
      this._compDirty = true;
      this._syncDirtyBadge();
    });
    grLbl.appendChild(grCb);
    grLbl.appendChild(el('span', '', { text: t('w13.vfx.grain') }));
    const grIn = el('input', 'fm-w12-lib-input', {
      id: 'w13-comp-grain-opacity',
      type: 'number',
      min: '0',
      max: '1',
      step: '0.005',
      'aria-label': t('w13.vfx.grainOpacity'),
      value: String(draft.grain.opacity),
    });
    grIn.addEventListener('input', () => {
      if (grIn.value === '' || !Number.isFinite(Number(grIn.value))) return;
      const prev = draft.grain.opacity;
      const next = round3(clampFinite(grIn.value, 0, 1, prev));
      if (next !== prev) {
        draft.grain.opacity = next;
        this._compDirty = true;
        this._syncDirtyBadge();
      }
    });
    grRow.appendChild(grLbl);
    grRow.appendChild(grIn);
    fxSec.appendChild(grRow);
    host.appendChild(fxSec);

    const saveBtn = el('button', 'fm-w12-btn fm-w12-btn-primary fm-btn-block', {
      id: 'w13-comp-save-btn',
      type: 'button',
      text: t('w13.vfx.saveComp'),
    });
    saveBtn.addEventListener('click', () => {
      this._saveCompositor().catch(() => {});
    });
    host.appendChild(saveBtn);
  }

  _renderGraphTab() {
    if (!this._graphPaneEl) return;
    const host = this._graphPaneEl;
    clearEl(host);
    const draft = this._graphDraft;

    const schemaRow = el('div', 'fm-w13-vfx-row');
    schemaRow.appendChild(el('span', 'fm-w13-vfx-badge', { text: GRAPH_SCHEMA }));
    schemaRow.appendChild(el('span', 'fm-w13-vfx-meta', {
      id: 'w13-graph-seq-label',
      text: this._graphLoadFailed ? 'seq ?' : `seq ${this._graphDoc.seq}`,
    }));
    host.appendChild(schemaRow);

    const graphErrText = this._resolveText(this._graphErrorInfo);
    const errBanner = el('div', 'fm-w13-vfx-error', {
      id: 'w13-graph-error-banner',
      role: 'alert',
      hidden: !graphErrText,
    });
    if (this._graphErrorInfo?.severity) {
      errBanner.dataset.severity = this._graphErrorInfo.severity;
    }
    if (graphErrText) {
      errBanner.appendChild(el('span', '', { text: graphErrText }));
    }
    if (this._graphConflict || this._graphRemoteDoc) {
      errBanner.hidden = false;
      const reloadRow = el('div', 'fm-w13-vfx-conflict-row');
      const reloadBtn = el('button', 'fm-btn fm-btn-xs', {
        id: 'w13-graph-reload-btn',
        type: 'button',
        text: t('w13.vfx.reloadBtn'),
      });
      reloadBtn.addEventListener('click', () => {
        this.load({ forceReload: true, target: 'graph' }).catch(() => {});
      });
      reloadRow.appendChild(reloadBtn);
      errBanner.appendChild(reloadRow);
    }
    host.appendChild(errBanner);

    let evalOrderText = '—';
    try {
      const evalSummary = evaluateGraphSidecarAtFrame(draft, Math.max(0, Math.floor(Number(this.getCurrentFrame()) || 0)), {
        evaluateOutputs: false,
      });
      evalOrderText = evalSummary.evalOrder.length > 0 ? evalSummary.evalOrder.join(' → ') : '—';
    } catch (err) {
      evalOrderText = '!';
      errBanner.hidden = false;
      errBanner.appendChild(el('span', '', { text: nfc(err?.message || 'Graph validation error') }));
    }

    const togglesRow = el('div', 'fm-w13-vfx-grid2');
    const enLbl = el('label', 'fm-w13-vfx-check');
    const enCb = el('input', '', { id: 'w13-graph-enabled', type: 'checkbox' });
    enCb.checked = Boolean(draft.enabled);
    enCb.addEventListener('change', () => {
      draft.enabled = enCb.checked;
      this._graphDirty = true;
      this._syncDirtyBadge();
    });
    enLbl.appendChild(enCb);
    enLbl.appendChild(el('span', '', { text: t('w13.vfx.graphEnabled') }));

    const mntLbl = el('label', 'fm-w13-vfx-check');
    const mntCb = el('input', '', { id: 'w13-graph-mount', type: 'checkbox' });
    mntCb.checked = draft.mountToStage !== false;
    mntCb.addEventListener('change', () => {
      draft.mountToStage = mntCb.checked;
      this._graphDirty = true;
      this._syncDirtyBadge();
    });
    mntLbl.appendChild(mntCb);
    mntLbl.appendChild(el('span', '', { text: t('w13.vfx.graphMount') }));
    togglesRow.appendChild(enLbl);
    togglesRow.appendChild(mntLbl);
    host.appendChild(togglesRow);

    const sfRow = el('div', 'fm-w13-vfx-grid2');
    const seedBox = el('div', 'fm-w13-vfx-field');
    seedBox.appendChild(el('label', 'fm-w13-vfx-lbl', { for: 'w13-graph-seed', text: t('w13.vfx.seed') }));
    const seedIn = el('input', 'fm-w12-lib-input', {
      id: 'w13-graph-seed',
      type: 'number',
      min: '0',
      max: '4294967295',
      step: '1',
      value: String(draft.seed ?? 1337),
    });
    seedIn.addEventListener('input', () => {
      if (seedIn.value === '' || !Number.isFinite(Number(seedIn.value))) return;
      const prev = draft.seed ?? 1337;
      const next = Math.round(clampFinite(seedIn.value, 0, 0xffffffff, prev));
      if (next !== prev) {
        draft.seed = next;
        this._graphDirty = true;
        this._syncDirtyBadge();
      }
    });
    seedBox.appendChild(seedIn);

    const fpsBox = el('div', 'fm-w13-vfx-field');
    fpsBox.appendChild(el('label', 'fm-w13-vfx-lbl', { for: 'w13-graph-fps', text: t('w13.vfx.fps') }));
    const fpsIn = el('input', 'fm-w12-lib-input', {
      id: 'w13-graph-fps',
      type: 'number',
      min: '1',
      max: '240',
      step: '1',
      value: String(draft.fps ?? 60),
    });
    fpsIn.addEventListener('input', () => {
      if (fpsIn.value === '' || !Number.isFinite(Number(fpsIn.value))) return;
      const prev = draft.fps ?? 60;
      const next = clampFinite(fpsIn.value, 1, 240, prev);
      if (next !== prev) {
        draft.fps = next;
        this._graphDirty = true;
        this._syncDirtyBadge();
      }
    });
    fpsBox.appendChild(fpsIn);
    sfRow.appendChild(seedBox);
    sfRow.appendChild(fpsBox);
    host.appendChild(sfRow);

    const orderBox = el('div', 'fm-w13-vfx-field');
    orderBox.appendChild(el('span', 'fm-w13-vfx-lbl', { text: t('w13.vfx.evalOrder') }));
    orderBox.appendChild(el('div', 'fm-w13-vfx-mono-box', {
      id: 'w13-graph-eval-order',
      text: evalOrderText,
    }));
    host.appendChild(orderBox);

    // Node list
    const nodeSec = el('fieldset', 'fm-w13-vfx-group');
    nodeSec.appendChild(el('legend', 'fm-w13-vfx-legend', {
      text: t('w13.vfx.graphNodes', { count: draft.nodes.length }),
    }));
    const nodesList = el('div', 'fm-w13-vfx-list', { id: 'w13-graph-nodes-list' });
    if (draft.nodes.length === 0) {
      nodesList.appendChild(el('div', 'fm-w13-vfx-empty', { text: t('w13.vfx.graphNoNodes') }));
    } else {
      draft.nodes.forEach((node, idx) => {
        const card = el('div', 'fm-w13-vfx-card');
        const head = el('div', 'fm-w13-vfx-row');
        const cb = el('input', '', {
          type: 'checkbox',
          'aria-label': t('w13.vfx.nodeEnabledAria', { name: node.id }),
        });
        cb.checked = node.enabled !== false;
        cb.addEventListener('change', () => {
          node.enabled = cb.checked;
          this._graphDirty = true;
          this._syncDirtyBadge();
        });
        head.appendChild(cb);
        head.appendChild(el('span', 'fm-w13-vfx-card-title', { text: `${node.id} · ${node.op}` }));
        const remBtn = el('button', 'fm-btn fm-btn-xs', {
          type: 'button',
          'aria-label': t('w13.vfx.removeNodeAria', { id: node.id }),
          text: t('w13.vfx.remove'),
        });
        remBtn.addEventListener('click', () => {
          const removedId = node.id;
          draft.nodes.splice(idx, 1);
          draft.edges = draft.edges.filter((e) => e.fromNode !== removedId && e.toNode !== removedId);
          this._graphDirty = true;
          this._syncDirtyBadge();
          this._renderGraphTab();
          document.getElementById('w13-graph-add-node-btn')?.focus?.();
        });
        head.appendChild(remBtn);
        card.appendChild(head);

        const inPorts = (node.inputs || []).map((p) => `${p.name}:${p.type}`).join(', ') || '—';
        const outPorts = (node.outputs || []).map((p) => `${p.name}:${p.type}`).join(', ') || '—';
        card.appendChild(el('div', 'fm-w13-vfx-ports', { text: `in[${inPorts}] → out[${outPorts}]` }));
        nodesList.appendChild(card);
      });
    }
    nodeSec.appendChild(nodesList);

    const addNodeBtn = el('button', 'fm-btn fm-btn-xs', {
      id: 'w13-graph-add-node-btn',
      type: 'button',
      text: t('w13.vfx.addNode'),
    });
    addNodeBtn.addEventListener('click', () => {
      let n = draft.nodes.length + 1;
      const used = new Set(draft.nodes.map((nd) => nd.id));
      while (used.has(`poly_${n}`)) n += 1;
      draft.nodes.push({
        id: `poly_${n}`,
        op: 'polygonRing',
        enabled: true,
        params: { sides: 6, radius: 90, cx: 0, cy: 0, rotation: 0 },
        inputs: [],
        outputs: [{ name: 'geometry', type: 'geometry' }],
      });
      this._graphDirty = true;
      this._syncDirtyBadge();
      this._renderTabWithFocus(() => this._renderGraphTab());
    });
    nodeSec.appendChild(addNodeBtn);
    host.appendChild(nodeSec);

    // .fremion-graph.json validator
    const assetSec = el('fieldset', 'fm-w13-vfx-group');
    assetSec.appendChild(el('legend', 'fm-w13-vfx-legend', { text: t('w13.vfx.assetLegend') }));
    const assetArea = el('textarea', 'fm-w12-lib-input fm-w13-vfx-textarea', {
      id: 'w13-graph-asset-input',
      rows: '4',
      placeholder: t('w13.vfx.assetPlaceholder'),
      'aria-label': t('w13.vfx.assetLegend'),
    });
    assetArea.value = this._assetText;
    assetArea.addEventListener('input', () => {
      this._assetText = assetArea.value;
    });
    assetSec.appendChild(assetArea);

    const valBtn = el('button', 'fm-btn fm-btn-xs', {
      id: 'w13-graph-validate-asset-btn',
      type: 'button',
      text: t('w13.vfx.validateAsset'),
    });
    valBtn.addEventListener('click', () => {
      this._validateAsset().catch(() => {});
    });
    assetSec.appendChild(valBtn);

    if (this._assetResultInfo) {
      const resEl = el('div', 'fm-w13-vfx-asset-result', {
        id: 'w13-graph-asset-result',
        role: this._assetResultInfo.valid ? 'status' : 'alert',
        text: this._resolveText(this._assetResultInfo),
      });
      resEl.dataset.valid = String(this._assetResultInfo.valid);
      assetSec.appendChild(resEl);
    }
    host.appendChild(assetSec);

    const saveBtn = el('button', 'fm-w12-btn fm-w12-btn-primary fm-btn-block', {
      id: 'w13-graph-save-btn',
      type: 'button',
      text: t('w13.vfx.saveGraph'),
    });
    saveBtn.addEventListener('click', () => {
      this._saveGraph().catch(() => {});
    });
    host.appendChild(saveBtn);
  }

  dispose() {
    this._ac.abort();
    if (this.panelRegistry && typeof this.panelRegistry.unregister === 'function') {
      this.panelRegistry.unregister('w13-vfx-graph-dock');
    }
    this._panelEl?.remove();
    this._panelEl = null;
  }
}

export default VfxGraphPanelController;

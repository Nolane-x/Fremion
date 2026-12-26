/**
 * Fremion Studio — Wave 12 System 1: Object & Layer Workspace (`W12-M4`, `ADR-058`)
 *
 * Pure browser-safe ESM controller enhancing `#left-panel-outliner` (WITHOUT altering
 * `#left-outliner-list`'s ARIA tree contract or 0-mutation frame scrub guarantee!)
 * and registering `#w12-batch-inspector-section` in `StudioPanelRegistry`.
 *
 * Zero node:* imports, zero unsafe DOM sinks, zero unseeded RNG, zero wall-clock calls,
 * zero external URLs, zero inline style strings, strict Vietnamese NFC normalization.
 */

import {
  createDefaultWorkspaceSidecar,
  cloneWorkspaceSidecar,
  hasGroupCycle,
} from '/src/studio/w12/sidecars/layout-guides-eval.js';
import { analyzeNodeEditability } from '/content-sidecar.js';

function nfc(val) {
  if (val === undefined || val === null) return '';
  return String(val).normalize('NFC');
}

function roundTo(val, digits = 2) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** digits;
  const r = Math.round(n * f) / f;
  return Object.is(r, -0) ? 0 : r;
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

function isCanvasWorkspaceMode(mode) {
  return mode === 'stage' || mode === 'character' || mode === 'camera';
}

function clearEl(node) {
  if (!node) return;
  while (node.firstChild) node.removeChild(node.firstChild);
}

const KIND_TYPES = Object.freeze({
  all: null,
  text: new Set(['TextNode', 'Text', 'RichText', 'TitleCard', 'Paragraph', 'BulletedList', 'CodeBlock']),
  math: new Set(['MathExpr', 'Tex', 'MathTex', 'TransformMatchingMath', 'Axes', 'NumberPlane', 'Graph2D', 'Matrix2D']),
  shape: new Set(['Rect', 'Rectangle', 'RoundedRect', 'Circle', 'Dot', 'Line', 'Arrow', 'Polygon', 'Arc', 'VectorPath', 'Brace', 'Table']),
  image: new Set(['ArchivalMedia', 'ImageNode', 'GeoMap2D', 'MultiPlaneMedia']),
  svg: new Set(['SvgMobject']),
  character: new Set(['StickCharacterRig']),
  group: new Set(['Group', 'RiemannGroup', 'Stack', 'FlexRow', 'FlexCol', 'ShutterMotionBlur']),
});

const CONTAINER_SKIP_TYPES = new Set(['Group', 'RiemannGroup', 'ShutterMotionBlur', 'Stack', 'FlexRow', 'FlexCol', 'TimelineRuler']);

export function classifyNodeKind(node) {
  if (!node) return 'shape';
  const typeName = nfc(node.constructor?.name || node.type || 'Node');
  for (const [kind, set] of Object.entries(KIND_TYPES)) {
    if (set && set.has(typeName)) return kind;
  }
  if (node.meta?.fremion?.kind) {
    const fk = String(node.meta.fremion.kind).toLowerCase();
    if (KIND_TYPES[fk]) return fk;
  }
  return 'shape';
}

export function classifyEditabilityTier(node) {
  if (!node) return 'direct';
  const analysis = analyzeNodeEditability(node);
  if (analysis.tier === 'studio-added') return 'studio';
  if (analysis.tier === 'imperative-guarded') return 'code-guarded';
  return 'direct';
}

function makeSlugId(prefix, seqNum) {
  return `${prefix}-${seqNum}`;
}

export class ObjectWorkspaceController {
  constructor(opts = {}) {
    this.t = typeof opts.t === 'function' ? opts.t : (k) => k;
    this.panelRegistry = opts.panelRegistry ?? null;
    this.buildHeaders = opts.buildHeaders ?? (() => ({ 'Content-Type': 'application/json' }));
    this.getStageContext = opts.getStageContext ?? (() => ({}));
    this.getLayoutSidecar = opts.getLayoutSidecar ?? (() => ({ version: 1, nodes: {}, waypoints: {} }));
    this.getContentSidecar = opts.getContentSidecar ?? (() => null);
    this.onCommitLayoutPatch = opts.onCommitLayoutPatch ?? (async () => {});
    this.onCommitContentPatch = opts.onCommitContentPatch ?? (async () => 0);
    this.onCommitCombinedBatch = typeof opts.onCommitCombinedBatch === 'function' ? opts.onCommitCombinedBatch : null;
    this.isPanActive = typeof opts.isPanActive === 'function' ? opts.isPanActive : (() => false);
    this.onPreviewNodes = opts.onPreviewNodes ?? (() => {});
    this.onSelectPrimary = opts.onSelectPrimary ?? (() => {});
    this.onSelectionChanged = opts.onSelectionChanged ?? (() => {});
    this.onFocusNode = opts.onFocusNode ?? (() => {});
    this.onDuplicateNodes = opts.onDuplicateNodes ?? (async () => {});
    this.onPasteNodes = opts.onPasteNodes ?? (async () => {});
    this.onDeleteNodes = opts.onDeleteNodes ?? (async () => {});
    this.onReplaceNode = opts.onReplaceNode ?? (() => {});
    this.onWorkspaceChanged = opts.onWorkspaceChanged ?? (() => {});
    this.onStatus = opts.onStatus ?? (() => {});
    this.onRequestRender = opts.onRequestRender ?? (() => {});

    this.outlinerPanelEl = opts.outlinerPanelEl ?? null;
    this.outlinerListEl = opts.outlinerListEl ?? null;
    this.outlinerSearchEl = opts.outlinerSearchEl ?? null;
    this.inspectorPanelEl = opts.inspectorPanelEl ?? null;
    this.stageViewportEl = opts.stageViewportEl ?? null;
    this.stageScaleBoxEl = opts.stageScaleBoxEl ?? null;
    this.gizmoSvgEl = opts.gizmoSvgEl ?? null;

    this._ac = new AbortController();
    this._localIdSeq = 0;

    // Synchronized multi-selection state
    this.selectedIds = new Set();
    this.primaryId = null;
    this._lastShiftAnchorId = null;

    // Workspace sidecar state (persisted in <stem>.workspace.json)
    this.workspace = cloneWorkspaceSidecar(createDefaultWorkspaceSidecar(0));
    this._saveQueue = Promise.resolve();

    // Ephemeral UI state
    this._filterKind = 'all';
    this._filterState = 'all';
    this._filterGroupId = 'all';
    this._isolatedIds = null; // null = not isolated; Set<string> = isolated subset
    this._clipboard = []; // serialized copied/cut node specs
    this._savedVisibility = new Map(); // nodeId -> original visible flag for Solo/Hide
    this._savedZIndex = new Map(); // nodeId -> original zIndex before workspace zOrder override
    this._lastStage = null;
    this._menuOpen = false;
    this._menuPrevFocus = null;
    this._marquee = null;
    this._lastSceneKey = '';
    this._loadSeq = 0;
    this._batchInitial = null;
    this._renamingGroupId = null;

    this._buildDom();
    this._registerPanels();
    this._bindEvents();
  }

  _nextId(prefix) {
    this._localIdSeq += 1;
    return makeSlugId(prefix, this._localIdSeq);
  }

  _buildDom() {
    // 1. Outliner Workspace Toolbar (inserted cleanly ABOVE #left-outliner-list without mutating tree ARIA)
    if (this.outlinerPanelEl && this.outlinerListEl) {
      this._outlinerToolsEl = el('div', { id: 'w12-outliner-toolbar', className: 'fm-w12-outliner-tools' });

      // Filter row
      const filterRow = el('div', { className: 'fm-w12-filter-row' });
      this._kindFilterEl = el('select', {
        id: 'w12-outliner-kind-filter',
        className: 'fm-w12-select fm-w12-select-compact',
        'aria-label': this.t('w12.obj.filterKindAria'),
        on: {
          change: () => {
            this._filterKind = this._kindFilterEl.value || 'all';
            this.applyOutlinerFilterAndBadges();
          },
        },
      });
      this._stateFilterEl = el('select', {
        id: 'w12-outliner-state-filter',
        className: 'fm-w12-select fm-w12-select-compact',
        'aria-label': this.t('w12.obj.filterStateAria'),
        on: {
          change: () => {
            this._filterState = this._stateFilterEl.value || 'all';
            this.applyOutlinerFilterAndBadges();
          },
        },
      });
      this._groupFilterEl = el('select', {
        id: 'w12-outliner-group-filter',
        className: 'fm-w12-select fm-w12-select-compact',
        'aria-label': this.t('w12.obj.filterGroupAria'),
        on: {
          change: () => {
            this._filterGroupId = this._groupFilterEl.value || 'all';
            this.applyOutlinerFilterAndBadges();
          },
        },
      });
      filterRow.append(this._kindFilterEl, this._stateFilterEl, this._groupFilterEl);

      // Selection & hierarchy action strip
      const actionRow = el('div', { className: 'fm-w12-action-strip', role: 'toolbar', 'aria-label': this.t('w12.obj.actionsAria') });
      this._btnSelectAll = el('button', { type: 'button', className: 'fm-w12-chip-btn', id: 'w12-sel-all-btn', on: { click: () => this.selectAll() } });
      this._btnInvertSel = el('button', { type: 'button', className: 'fm-w12-chip-btn', id: 'w12-sel-invert-btn', on: { click: () => this.invertSelection() } });
      this._btnGroup = el('button', { type: 'button', className: 'fm-w12-chip-btn', id: 'w12-group-btn', on: { click: () => this.groupSelection() } });
      this._btnUngroup = el('button', { type: 'button', className: 'fm-w12-chip-btn', id: 'w12-ungroup-btn', on: { click: () => this.ungroupSelection() } });
      this._btnLock = el('button', { type: 'button', className: 'fm-w12-chip-btn', id: 'w12-lock-btn', 'aria-pressed': 'false', on: { click: () => this.toggleLockSelection() } });
      this._btnHide = el('button', { type: 'button', className: 'fm-w12-chip-btn', id: 'w12-hide-btn', 'aria-pressed': 'false', on: { click: () => this.toggleHideSelection() } });
      this._btnIsolate = el('button', { type: 'button', className: 'fm-w12-chip-btn', id: 'w12-isolate-btn', 'aria-pressed': 'false', on: { click: () => this.toggleIsolateSelection() } });
      this._btnFocus = el('button', { type: 'button', className: 'fm-w12-chip-btn', id: 'w12-focus-btn', on: { click: () => this.focusSelection() } });
      this._btnMenu = el('button', {
        type: 'button',
        className: 'fm-w12-chip-btn',
        id: 'w12-obj-menu-btn',
        'aria-haspopup': 'menu',
        'aria-expanded': 'false',
        text: '⋯',
        on: {
          click: () => {
            const rect = this._btnMenu.getBoundingClientRect();
            this.openContextMenu(rect.left, rect.bottom + 4, this._btnMenu);
          },
        },
      });
      actionRow.append(
        this._btnSelectAll,
        this._btnInvertSel,
        this._btnGroup,
        this._btnUngroup,
        this._btnLock,
        this._btnHide,
        this._btnIsolate,
        this._btnFocus,
        this._btnMenu,
      );

      // Z-order row
      const zRow = el('div', { className: 'fm-w12-action-strip fm-w12-z-row' });
      this._selCountBadge = el('span', { className: 'fm-w12-meta-pill', id: 'w12-sel-count-badge', text: '0' });
      this._btnZFront = el('button', { type: 'button', className: 'fm-w12-chip-btn', id: 'w12-z-front-btn', text: '⤒', on: { click: () => this.changeZOrder('front') } });
      this._btnZUp = el('button', { type: 'button', className: 'fm-w12-chip-btn', id: 'w12-z-up-btn', text: '↑', on: { click: () => this.changeZOrder('up') } });
      this._btnZDown = el('button', { type: 'button', className: 'fm-w12-chip-btn', id: 'w12-z-down-btn', text: '↓', on: { click: () => this.changeZOrder('down') } });
      this._btnZBack = el('button', { type: 'button', className: 'fm-w12-chip-btn', id: 'w12-z-back-btn', text: '⤓', on: { click: () => this.changeZOrder('back') } });
      this._btnTierSel = el('button', { type: 'button', className: 'fm-w12-chip-btn', id: 'w12-sel-kind-btn', on: { click: () => this.selectSameKind() } });
      this._tierBadge = el('span', { className: 'fm-w12-tier-badge', id: 'w12-selected-tier-badge', hidden: true });
      zRow.append(this._selCountBadge, this._btnZFront, this._btnZUp, this._btnZDown, this._btnZBack, this._btnTierSel, this._tierBadge);

      // Selection Sets strip
      this._setsBarEl = el('div', { id: 'w12-selection-sets-bar', className: 'fm-w12-sets-bar' });
      const setsHead = el('div', { className: 'fm-w12-sets-head' });
      this._setsTitleEl = el('span', { className: 'fm-w12-mini-label' });
      this._setNameInput = el('input', {
        type: 'text',
        id: 'w12-selection-set-name',
        className: 'fm-w12-input fm-w12-input-compact',
        autocomplete: 'off',
        spellcheck: 'false',
        maxlength: '64',
        on: {
          keydown: (ev) => {
            if (ev.key === 'Enter') {
              ev.preventDefault();
              this.saveSelectionSet(this._setNameInput.value);
            }
          },
        },
      });
      this._btnSaveSet = el('button', {
        type: 'button',
        id: 'w12-save-set-btn',
        className: 'fm-w12-chip-btn fm-w12-chip-accent',
        on: { click: () => this.saveSelectionSet(this._setNameInput.value) },
      });
      setsHead.append(this._setsTitleEl, this._setNameInput, this._btnSaveSet);
      this._setsListEl = el('div', { id: 'w12-selection-sets-list', className: 'fm-w12-sets-list' });
      this._setsBarEl.append(setsHead, this._setsListEl);

      // Nested groups list
      this._groupsPanelEl = el('div', { id: 'w12-groups-panel', className: 'fm-w12-groups-panel', hidden: true });
      this._groupsListEl = el('div', { id: 'w12-groups-list', className: 'fm-w12-groups-list' });
      this._groupsPanelEl.append(this._groupsListEl);

      this._outlinerToolsEl.append(filterRow, actionRow, zRow, this._setsBarEl, this._groupsPanelEl);
      this.outlinerPanelEl.insertBefore(this._outlinerToolsEl, this.outlinerListEl);
    }

    // 2. Batch Multi-Object Inspector Section (#w12-batch-inspector-section)
    this._batchSectionEl = el('section', {
      id: 'w12-batch-inspector-section',
      className: 'fm-panel-section fm-w12-batch-section',
      hidden: true,
      'aria-label': this.t('w12.batch.title'),
    });
    const batchHead = el('div', { className: 'fm-panel-heading-row' });
    this._batchTitleEl = el('span', { className: 'fm-panel-heading' });
    this._batchCountEl = el('span', { className: 'fm-w12-meta-pill', id: 'w12-batch-count' });
    batchHead.append(this._batchTitleEl, this._batchCountEl);

    const batchGrid = el('div', { className: 'fm-w12-batch-grid' });
    this._batchDxInput = el('input', { type: 'number', id: 'w12-batch-dx', className: 'fm-w12-input', step: '1', value: '0' });
    this._batchDyInput = el('input', { type: 'number', id: 'w12-batch-dy', className: 'fm-w12-input', step: '1', value: '0' });
    this._batchOpacityInput = el('input', { type: 'number', id: 'w12-batch-opacity', className: 'fm-w12-input', step: '0.05', min: '0', max: '1', placeholder: '' });
    this._batchScaleInput = el('input', { type: 'number', id: 'w12-batch-scale', className: 'fm-w12-input', step: '0.05', min: '0.05', max: '20', placeholder: '' });
    this._batchRotInput = el('input', { type: 'number', id: 'w12-batch-rotation', className: 'fm-w12-input', step: '1', placeholder: '' });
    this._batchColorInput = el('input', { type: 'text', id: 'w12-batch-color', className: 'fm-w12-input', placeholder: '#EAB308' });
    this._batchEnterInput = el('input', { type: 'number', id: 'w12-batch-enter', className: 'fm-w12-input', step: '0.1', min: '0', placeholder: '' });
    this._batchExitInput = el('input', { type: 'number', id: 'w12-batch-exit', className: 'fm-w12-input', step: '0.1', min: '0', placeholder: '' });

    this._batchLabels = {};
    const makeBatchField = (key, input) => {
      const lbl = el('span', { className: 'fm-w12-field-label' });
      this._batchLabels[key] = lbl;
      return el('label', { className: 'fm-w12-field' }, [lbl, input]);
    };
    batchGrid.append(
      makeBatchField('dx', this._batchDxInput),
      makeBatchField('dy', this._batchDyInput),
      makeBatchField('opacity', this._batchOpacityInput),
      makeBatchField('scale', this._batchScaleInput),
      makeBatchField('rotation', this._batchRotInput),
      makeBatchField('color', this._batchColorInput),
      makeBatchField('enter', this._batchEnterInput),
      makeBatchField('exit', this._batchExitInput),
    );
    this._batchApplyBtn = el('button', {
      type: 'button',
      id: 'w12-batch-apply-btn',
      className: 'fm-btn fm-btn-primary fm-btn-block fm-w12-batch-apply',
      on: { click: () => this.applyBatchEdits() },
    });
    this._batchMixedHint = el('div', { id: 'w12-batch-mixed-hint', className: 'fm-w12-hint' });
    this._batchSectionEl.append(batchHead, this._batchMixedHint, batchGrid, this._batchApplyBtn);

    if (this.inspectorPanelEl) {
      const gizmoSec = document.getElementById('gizmo-section');
      if (gizmoSec && gizmoSec.parentNode === this.inspectorPanelEl) {
        this.inspectorPanelEl.insertBefore(this._batchSectionEl, gizmoSec.nextSibling);
      } else {
        this.inspectorPanelEl.appendChild(this._batchSectionEl);
      }
    }

    // 3. Stage Isolate Banner & Marquee Box
    if (this.stageViewportEl) {
      this._isolateBannerEl = el('div', {
        id: 'w12-isolate-banner',
        className: 'fm-w12-isolate-banner',
        role: 'status',
        'aria-live': 'polite',
        hidden: true,
      });
      this._isolateBannerText = el('span', { id: 'w12-isolate-banner-text' });
      this._isolateExitBtn = el('button', {
        type: 'button',
        id: 'w12-isolate-exit-btn',
        className: 'fm-w12-chip-btn fm-w12-chip-accent',
        on: { click: () => this.exitIsolate() },
      });
      this._isolateBannerEl.append(this._isolateBannerText, this._isolateExitBtn);
      this.stageViewportEl.appendChild(this._isolateBannerEl);

      this._marqueeBoxEl = el('div', {
        id: 'w12-marquee-box',
        className: 'fm-w12-marquee-box',
        hidden: true,
        'aria-hidden': 'true',
      });
      this.stageViewportEl.appendChild(this._marqueeBoxEl);
    }

    // 4. Accessible Context Menu (#w12-context-menu)
    this._contextMenuEl = el('div', {
      id: 'w12-context-menu',
      className: 'fm-w12-context-menu',
      role: 'menu',
      hidden: true,
      'aria-label': this.t('w12.menu.aria'),
    });
    document.body.appendChild(this._contextMenuEl);

    this.refreshLanguage();
  }

  _registerPanels() {
    if (!this.panelRegistry) return;
    if (!this.panelRegistry.get('w12-batch-inspector')) {
      this.panelRegistry.register({
        id: 'w12-batch-inspector',
        slot: 'inspector-section',
        labelKey: 'w12.batch.title',
        order: 18,
        element: this._batchSectionEl,
      });
    }
    if (this._isolateBannerEl && !this.panelRegistry.get('w12-isolate-banner')) {
      this.panelRegistry.register({
        id: 'w12-isolate-banner',
        slot: 'stage-overlay',
        labelKey: 'w12.obj.isolate',
        order: 42,
        element: this._isolateBannerEl,
      });
    }
  }

  _bindEvents() {
    const sig = { signal: this._ac.signal };

    // Intercept Shift/Ctrl/Meta clicks on Outliner tree items WITHOUT breaking normal single click
    if (this.outlinerListEl) {
      this.outlinerListEl.addEventListener('click', (ev) => {
        const btn = ev.target?.closest?.('[data-outliner-node-id]');
        if (!btn) return;
        const nodeId = nfc(btn.dataset.outlinerNodeId);
        if (!nodeId) return;
        if (ev.shiftKey) {
          ev.preventDefault();
          ev.stopPropagation();
          this._selectRangeTo(nodeId);
        } else if (ev.ctrlKey || ev.metaKey) {
          ev.preventDefault();
          ev.stopPropagation();
          this.toggleSelect(nodeId);
        } else {
          this.setSingleSelection(nodeId, { notifyPrimary: false });
        }
      }, { capture: true, signal: this._ac.signal });

      this.outlinerListEl.addEventListener('contextmenu', (ev) => {
        const btn = ev.target?.closest?.('[data-outliner-node-id]');
        if (!btn) return;
        ev.preventDefault();
        const nodeId = nfc(btn.dataset.outlinerNodeId);
        if (nodeId && !this.selectedIds.has(nodeId)) {
          this.setSingleSelection(nodeId);
        }
        this.openContextMenu(ev.clientX, ev.clientY, btn);
      }, sig);

      this.outlinerListEl.addEventListener('keydown', (ev) => {
        if ((ev.shiftKey && ev.key === 'F10') || ev.key === 'ContextMenu') {
          const active = document.activeElement?.closest?.('[data-outliner-node-id]');
          if (!active) return;
          ev.preventDefault();
          const nodeId = nfc(active.dataset.outlinerNodeId);
          if (nodeId && !this.selectedIds.has(nodeId)) this.setSingleSelection(nodeId);
          const rect = active.getBoundingClientRect();
          this.openContextMenu(rect.left + 12, rect.bottom + 2, active);
        }
      }, sig);
    }

    // Stage viewport marquee drag + contextmenu
    if (this.stageViewportEl) {
      this.stageViewportEl.addEventListener('contextmenu', (ev) => {
        if (ev.target?.closest?.('.fm-w12-ruler, .fm-w12-zoom-bar, .fm-w12-isolate-banner')) return;
        ev.preventDefault();
        this.openContextMenu(ev.clientX, ev.clientY, this.stageViewportEl);
      }, sig);

      this.stageViewportEl.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0) return;
        if (ev.altKey) return; // reserve Alt+drag for pan
        if (this.stageViewportEl.dataset.handMode === 'true') return;
        if (this.isPanActive()) return;
        if (ev.target?.closest?.('button, input, select, [data-gizmo-handle], .fm-w12-ruler, .fm-w12-zoom-bar, .fm-w12-isolate-banner, [data-w12-guide-id], [data-w12-group-handle]')) return;

        // Only start marquee when clicking on empty stage background (or Shift+drag)
        const ctx = this.getStageContext();
        if (!ctx?.stage) return;
        const startClientX = ev.clientX;
        const startClientY = ev.clientY;
        const additive = ev.shiftKey || ev.ctrlKey || ev.metaKey;
        let active = false;

        const onMove = (mev) => {
          const dist = Math.hypot(mev.clientX - startClientX, mev.clientY - startClientY);
          if (!active && dist < 8) return;
          if (!active) {
            // Check if a gizmo node drag is already active
            if (ctx.isGizmoDragging?.()) {
              cleanup();
              return;
            }
            active = true;
          }
          const vpRect = this.stageViewportEl.getBoundingClientRect();
          const x0 = Math.max(0, Math.min(startClientX, mev.clientX) - vpRect.left);
          const y0 = Math.max(0, Math.min(startClientY, mev.clientY) - vpRect.top);
          const x1 = Math.min(vpRect.width, Math.max(startClientX, mev.clientX) - vpRect.left);
          const y1 = Math.min(vpRect.height, Math.max(startClientY, mev.clientY) - vpRect.top);
          this._marqueeBoxEl.hidden = false;
          this._marqueeBoxEl.style.setProperty('--mx', `${roundTo(x0, 1)}px`);
          this._marqueeBoxEl.style.setProperty('--my', `${roundTo(y0, 1)}px`);
          this._marqueeBoxEl.style.setProperty('--mw', `${roundTo(Math.max(0, x1 - x0), 1)}px`);
          this._marqueeBoxEl.style.setProperty('--mh', `${roundTo(Math.max(0, y1 - y0), 1)}px`);
          this._marquee = {
            left: Math.min(startClientX, mev.clientX),
            top: Math.min(startClientY, mev.clientY),
            right: Math.max(startClientX, mev.clientX),
            bottom: Math.max(startClientY, mev.clientY),
          };
        };

        const cleanup = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
          if (this._marqueeBoxEl) this._marqueeBoxEl.hidden = true;
        };

        const onUp = () => {
          const box = this._marquee;
          this._marquee = null;
          cleanup();
          if (active && box) {
            this._selectNodesInClientRect(box, { additive });
          }
        };

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
      }, sig);
    }

    // Global keyboard shortcuts (Ctrl+G, Ctrl+Shift+G, Ctrl+C/X/V/D, L/H/I, Escape exit isolate)
    document.addEventListener('keydown', (ev) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (this._menuOpen) {
        this._handleMenuKeyDown(ev);
        return;
      }
      if (!isCanvasWorkspaceMode(document.documentElement?.dataset?.fmWorkspaceMode)) return;
      const tag = ev.target?.tagName?.toLowerCase?.() || '';
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || ev.target?.isContentEditable) return;
      const mod = ev.ctrlKey || ev.metaKey;
      const lowerKey = (ev.key || '').toLowerCase();
      if (mod && lowerKey === 'g' && !ev.shiftKey) {
        if (this.selectedIds.size >= 1) {
          ev.preventDefault();
          this.groupSelection();
        }
      } else if (mod && lowerKey === 'g' && ev.shiftKey) {
        ev.preventDefault();
        this.ungroupSelection();
      } else if (mod && lowerKey === 'd' && this.selectedIds.size > 0) {
        ev.preventDefault();
        this.duplicateSelection();
      } else if (mod && lowerKey === 'c' && this.selectedIds.size > 0 && !window.getSelection?.()?.toString()) {
        this.copySelection();
      } else if (mod && lowerKey === 'x' && this.selectedIds.size > 0 && !window.getSelection?.()?.toString()) {
        this.cutSelection();
      } else if (mod && lowerKey === 'v' && this._clipboard.length > 0) {
        ev.preventDefault();
        this.pasteClipboard();
      } else if (!mod && !ev.altKey && !ev.shiftKey && lowerKey === 'l' && this.selectedIds.size > 0) {
        ev.preventDefault();
        this.toggleLockSelection();
      } else if (!mod && !ev.altKey && !ev.shiftKey && lowerKey === 'h' && this.selectedIds.size > 0) {
        ev.preventDefault();
        this.toggleHideSelection();
      } else if (!mod && !ev.altKey && !ev.shiftKey && lowerKey === 'i' && (this.selectedIds.size > 0 || this._isolatedIds)) {
        ev.preventDefault();
        this.toggleIsolateSelection();
      } else if (ev.key === 'Escape' && this._isolatedIds) {
        ev.preventDefault();
        this.exitIsolate();
      }
    }, sig);

    // Close context menu on outside pointerdown
    document.addEventListener('pointerdown', (ev) => {
      if (this._menuOpen && !this._contextMenuEl.contains(ev.target)) {
        this.closeContextMenu({ restoreFocus: false });
      }
    }, sig);
  }

  refreshLanguage() {
    const tr = this.t;
    if (this._kindFilterEl) {
      const prev = this._kindFilterEl.value || 'all';
      clearEl(this._kindFilterEl);
      for (const [val, key] of [
        ['all', 'w12.obj.kindAll'],
        ['text', 'w12.obj.kindText'],
        ['math', 'w12.obj.kindMath'],
        ['shape', 'w12.obj.kindShape'],
        ['image', 'w12.obj.kindImage'],
        ['svg', 'w12.obj.kindSvg'],
        ['character', 'w12.obj.kindCharacter'],
        ['group', 'w12.obj.kindGroup'],
      ]) {
        this._kindFilterEl.appendChild(el('option', { value: val, text: tr(key), selected: val === prev }));
      }
    }
    if (this._stateFilterEl) {
      const prev = this._stateFilterEl.value || 'all';
      clearEl(this._stateFilterEl);
      for (const [val, key] of [
        ['all', 'w12.obj.stateAll'],
        ['visible', 'w12.obj.stateVisible'],
        ['hidden', 'w12.obj.stateHidden'],
        ['locked', 'w12.obj.stateLocked'],
        ['studio', 'w12.obj.stateStudio'],
        ['code-guarded', 'w12.obj.stateCodeGuarded'],
      ]) {
        this._stateFilterEl.appendChild(el('option', { value: val, text: tr(key), selected: val === prev }));
      }
    }
    this._syncGroupFilterOptions();

    if (this._btnSelectAll) this._btnSelectAll.textContent = tr('w12.obj.selectAllShort');
    if (this._btnSelectAll) this._btnSelectAll.setAttribute('title', tr('w12.obj.selectAll'));
    if (this._btnInvertSel) this._btnInvertSel.textContent = tr('w12.obj.invertShort');
    if (this._btnInvertSel) this._btnInvertSel.setAttribute('title', tr('w12.obj.invert'));
    if (this._btnGroup) this._btnGroup.textContent = tr('w12.obj.groupShort');
    if (this._btnGroup) this._btnGroup.setAttribute('title', tr('w12.obj.groupTitle'));
    if (this._btnUngroup) this._btnUngroup.textContent = tr('w12.obj.ungroupShort');
    if (this._btnUngroup) this._btnUngroup.setAttribute('title', tr('w12.obj.ungroupTitle'));
    if (this._btnLock) this._btnLock.textContent = tr('w12.obj.lockShort');
    if (this._btnLock) this._btnLock.setAttribute('title', tr('w12.obj.lock'));
    if (this._btnHide) this._btnHide.textContent = tr('w12.obj.hideShort');
    if (this._btnHide) this._btnHide.setAttribute('title', tr('w12.obj.hide'));
    if (this._btnIsolate) this._btnIsolate.textContent = tr('w12.obj.isolateShort');
    if (this._btnIsolate) this._btnIsolate.setAttribute('title', tr('w12.obj.isolate'));
    if (this._btnFocus) this._btnFocus.textContent = tr('w12.obj.focusShort');
    if (this._btnFocus) this._btnFocus.setAttribute('title', tr('w12.obj.focus'));
    if (this._btnTierSel) this._btnTierSel.textContent = tr('w12.obj.sameKindShort');
    if (this._btnTierSel) this._btnTierSel.setAttribute('title', tr('w12.obj.selectByKind'));
    if (this._btnZFront) this._btnZFront.setAttribute('title', tr('w12.obj.zFront'));
    if (this._btnZUp) this._btnZUp.setAttribute('title', tr('w12.obj.zUp'));
    if (this._btnZDown) this._btnZDown.setAttribute('title', tr('w12.obj.zDown'));
    if (this._btnZBack) this._btnZBack.setAttribute('title', tr('w12.obj.zBack'));

    if (this._setsTitleEl) this._setsTitleEl.textContent = tr('w12.obj.setsLabel');
    if (this._setNameInput) this._setNameInput.setAttribute('placeholder', tr('w12.obj.setPlaceholder'));
    if (this._btnSaveSet) this._btnSaveSet.textContent = tr('w12.obj.saveSet');

    if (this._batchTitleEl) this._batchTitleEl.textContent = tr('w12.batch.title');
    if (this._batchApplyBtn) this._batchApplyBtn.textContent = tr('w12.batch.apply');
    if (this._batchLabels.dx) this._batchLabels.dx.textContent = tr('w12.batch.dx');
    if (this._batchLabels.dy) this._batchLabels.dy.textContent = tr('w12.batch.dy');
    if (this._batchLabels.opacity) this._batchLabels.opacity.textContent = tr('w12.batch.opacity');
    if (this._batchLabels.scale) this._batchLabels.scale.textContent = tr('w12.batch.scale');
    if (this._batchLabels.rotation) this._batchLabels.rotation.textContent = tr('w12.batch.rotation');
    if (this._batchLabels.color) this._batchLabels.color.textContent = tr('w12.batch.color');
    if (this._batchLabels.enter) this._batchLabels.enter.textContent = tr('w12.batch.enter');
    if (this._batchLabels.exit) this._batchLabels.exit.textContent = tr('w12.batch.exit');
    if (this._isolateExitBtn) this._isolateExitBtn.textContent = tr('w12.obj.exitIsolate');

    this._renderSelectionSets();
    this._renderGroupsPanel();
    this._syncSelectionUi();
    this._syncIsolateBanner();
  }

  /* ======================== Server Persistence ======================== */

  async loadWorkspace({ sceneKey = '' } = {}) {
    const seq = ++this._loadSeq;
    const curStage = this.getStageContext()?.stage ?? null;
    const stageChanged = Boolean(curStage && curStage !== this._lastStage);
    const sceneChanged = Boolean(sceneKey && sceneKey !== this._lastSceneKey);
    if (sceneChanged || stageChanged) {
      if (sceneKey) this._lastSceneKey = sceneKey;
      if (stageChanged) this._lastStage = curStage;
      if (sceneChanged) {
        this.selectedIds.clear();
        this.primaryId = null;
        this._isolatedIds = null;
        this._renamingGroupId = null;
      }
      this._savedVisibility.clear();
      this._savedZIndex.clear();
    }
    try {
      const res = await fetch('/api/workspace', { headers: this.buildHeaders() });
      if (!res.ok || seq !== this._loadSeq) return this.workspace;
      const data = await res.json();
      if (seq !== this._loadSeq) return this.workspace;
      if (data?.workspace) {
        this.workspace = cloneWorkspaceSidecar(data.workspace);
        this.applyNodeStatesToStage();
        this._syncGroupFilterOptions();
        this._renderSelectionSets();
        this._renderGroupsPanel();
        this.applyOutlinerFilterAndBadges();
        this.onWorkspaceChanged(this.workspace);
      }
    } catch {
      // Keep local default when server unreachable during teardown
    }
    return this.workspace;
  }

  handleServerUpdate(info = {}) {
    if (Number.isInteger(info?.seq) && info.seq <= this.workspace.seq) return;
    this.loadWorkspace().catch(() => {});
  }

  patchWorkspace(partialOrUpdater) {
    const task = this._saveQueue.then(async () => {
      const partial = typeof partialOrUpdater === 'function'
        ? partialOrUpdater(this.workspace)
        : partialOrUpdater;
      if (!partial || typeof partial !== 'object') return this.workspace;
      try {
        const res = await fetch('/api/workspace', {
          method: 'PATCH',
          headers: this.buildHeaders(),
          body: JSON.stringify(partial),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data?.workspace) {
          this.workspace = cloneWorkspaceSidecar(data.workspace);
          this.applyNodeStatesToStage();
          this._syncGroupFilterOptions();
          this._renderSelectionSets();
          this._renderGroupsPanel();
          this.applyOutlinerFilterAndBadges();
          this.onWorkspaceChanged(this.workspace);
          return this.workspace;
        }
        if (res.status === 409) {
          await this.loadWorkspace();
        }
      } catch {
        // Network error — keep optimistic local state
      }
      return this.workspace;
    });
    this._saveQueue = task.catch(() => {});
    return task;
  }

  /* ======================== Node Inspection & States ======================== */

  collectStageNodes() {
    const ctx = this.getStageContext();
    const stage = ctx?.stage;
    if (!stage) return [];
    const out = [];
    const seen = new WeakSet();
    const visit = (node, layer) => {
      if (!node || seen.has(node)) return;
      seen.add(node);
      if (node.id && node.id !== 'stage_root' && node.id !== 'stage_hud') {
        const typeName = nfc(node.constructor?.name || node.type || 'Node');
        if (!CONTAINER_SKIP_TYPES.has(typeName)) {
          out.push({ id: nfc(node.id), node, layer, typeName, kind: classifyNodeKind(node), tier: classifyEditabilityTier(node) });
        }
      }
      if (Array.isArray(node.children)) {
        for (const ch of node.children) visit(ch, layer);
      }
    };
    visit(stage.root, 'world');
    visit(stage.hud, 'hud');
    return out;
  }

  findNodeById(nodeId) {
    const target = nfc(nodeId);
    const list = this.collectStageNodes();
    return list.find((e) => e.id === target)?.node ?? null;
  }

  isNodeLocked(nodeId) {
    const id = nfc(nodeId);
    if (this.workspace.nodeStates?.[id]?.locked) return true;
    for (const g of this.workspace.groups || []) {
      if (g.locked && g.memberNodeIds?.includes(id)) return true;
      if (g.memberNodeIds?.includes(id) && this._isAncestorGroupFlag(g.parentGroupId, 'locked')) return true;
    }
    return false;
  }

  _isAncestorGroupFlag(groupId, flag) {
    let cur = groupId;
    const seen = new Set();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const grp = (this.workspace.groups || []).find((g) => g.id === cur);
      if (!grp) break;
      if (grp[flag]) return true;
      cur = grp.parentGroupId;
    }
    return false;
  }

  isNodeHidden(nodeId) {
    const id = nfc(nodeId);
    if (this.workspace.nodeStates?.[id]?.hidden) return true;
    for (const g of this.workspace.groups || []) {
      if (g.hidden && g.memberNodeIds?.includes(id)) return true;
      if (g.memberNodeIds?.includes(id) && this._isAncestorGroupFlag(g.parentGroupId, 'hidden')) return true;
    }
    return false;
  }

  applyNodeStatesToStage() {
    const stage = this.getStageContext()?.stage ?? null;
    if (stage !== this._lastStage) {
      this._lastStage = stage;
      this._savedVisibility.clear();
      this._savedZIndex.clear();
    }
    const nodes = this.collectStageNodes();
    for (const { id, node } of nodes) {
      if (!this._savedVisibility.has(id)) {
        const baseVis = Object.hasOwn(node, '_fmWorkspaceBaseVisible')
          ? Boolean(node._fmWorkspaceBaseVisible)
          : (node.visible !== false);
        this._savedVisibility.set(id, baseVis);
      }
      const hiddenByState = this.isNodeHidden(id);
      const hiddenByIsolate = this._isolatedIds !== null && !this._isolatedIds.has(id);
      const isHidden = hiddenByState || hiddenByIsolate;
      const deletedByContent = Array.isArray(node._updaters) && node._updaters.some((u) => u?.id === '__fm_content_deleted');
      if (deletedByContent) {
        node.visible = false;
        if (node._initialState && typeof node._initialState === 'object') {
          node._initialState.visible = false;
        }
        if (node._domElement?.style) node._domElement.style.display = 'none';
      } else {
        const nextVisible = isHidden ? false : (this._savedVisibility.get(id) ?? true);
        node.visible = nextVisible;
        if (node._initialState && typeof node._initialState === 'object') {
          node._initialState.visible = nextVisible;
        }
        if (isHidden) {
          if (typeof node.addUpdater === 'function') {
            node.addUpdater((n) => { n.visible = false; }, { priority: 1e9, id: '__fm_workspace_hidden' });
          }
          if (node._domElement?.style) node._domElement.style.display = 'none';
        } else {
          if (typeof node.removeUpdater === 'function') {
            node.removeUpdater('__fm_workspace_hidden');
          }
          if (node._domElement?.style && node._domElement.style.display === 'none') {
            node._domElement.style.display = '';
          }
        }
      }

      if (!this._savedZIndex.has(id)) {
        const baseZ = Object.hasOwn(node, '_fmWorkspaceBaseZIndex') && Number.isFinite(node._fmWorkspaceBaseZIndex)
          ? node._fmWorkspaceBaseZIndex
          : (Number.isFinite(node.zIndex) ? node.zIndex : 0);
        this._savedZIndex.set(id, baseZ);
      }
      const st = this.workspace.nodeStates?.[id];
      const nextZ = (st && Number.isFinite(st.zOrder)) ? st.zOrder : (this._savedZIndex.get(id) ?? 0);
      node.zIndex = nextZ;
      if (node._initialState && typeof node._initialState === 'object') {
        node._initialState.zIndex = nextZ;
      }
    }
    this.onRequestRender();
  }

  /* ======================== Synchronized Selection Store ======================== */

  setSingleSelection(nodeId, { notifyPrimary = true } = {}) {
    const id = nodeId ? nfc(nodeId) : null;
    this.selectedIds.clear();
    if (id) {
      this.selectedIds.add(id);
      this.primaryId = id;
      this._lastShiftAnchorId = id;
    } else {
      this.primaryId = null;
    }
    if (notifyPrimary) this.onSelectPrimary(this.primaryId);
    this._syncSelectionUi();
    this.onSelectionChanged([...this.selectedIds], this.primaryId);
  }

  setMultiSelection(ids, primary = null) {
    this.selectedIds.clear();
    for (const raw of ids || []) {
      const id = nfc(raw);
      if (id) this.selectedIds.add(id);
    }
    if (primary && this.selectedIds.has(nfc(primary))) {
      this.primaryId = nfc(primary);
    } else {
      this.primaryId = this.selectedIds.values().next().value ?? null;
    }
    if (this.primaryId) this.onSelectPrimary(this.primaryId);
    this._syncSelectionUi();
    this.onSelectionChanged([...this.selectedIds], this.primaryId);
  }

  toggleSelect(nodeId) {
    const id = nfc(nodeId);
    if (!id) return;
    if (this.selectedIds.has(id)) {
      this.selectedIds.delete(id);
      if (this.primaryId === id) {
        this.primaryId = this.selectedIds.values().next().value ?? null;
      }
    } else {
      this.selectedIds.add(id);
      this.primaryId = id;
      this._lastShiftAnchorId = id;
    }
    this.onSelectPrimary(this.primaryId);
    this._syncSelectionUi();
    this.onSelectionChanged([...this.selectedIds], this.primaryId);
  }

  _selectRangeTo(targetId) {
    const allIds = [...(this.outlinerListEl?.querySelectorAll?.('[data-outliner-node-id]') || [])]
      .filter((el) => !el.closest('[role="none"]')?.hidden)
      .map((el) => nfc(el.dataset.outlinerNodeId));
    if (allIds.length === 0) {
      this.setSingleSelection(targetId);
      return;
    }
    const anchor = this._lastShiftAnchorId || this.primaryId || allIds[0];
    const i0 = allIds.indexOf(anchor);
    const i1 = allIds.indexOf(nfc(targetId));
    if (i0 === -1 || i1 === -1) {
      this.setSingleSelection(targetId);
      return;
    }
    const start = Math.min(i0, i1);
    const end = Math.max(i0, i1);
    this.selectedIds.clear();
    for (let i = start; i <= end; i += 1) {
      this.selectedIds.add(allIds[i]);
    }
    this.primaryId = nfc(targetId);
    this.onSelectPrimary(this.primaryId);
    this._syncSelectionUi();
    this.onSelectionChanged([...this.selectedIds], this.primaryId);
  }

  selectAll() {
    const ids = this.collectStageNodes().map((e) => e.id);
    this.setMultiSelection(ids, ids[0] ?? null);
  }

  invertSelection() {
    const all = this.collectStageNodes().map((e) => e.id);
    const next = all.filter((id) => !this.selectedIds.has(id));
    this.setMultiSelection(next, next[0] ?? null);
  }

  selectByKind(kind) {
    const targetKind = String(kind || 'all').toLowerCase();
    const all = this.collectStageNodes();
    const ids = targetKind === 'all'
      ? all.map((e) => e.id)
      : all.filter((e) => e.kind === targetKind).map((e) => e.id);
    this.setMultiSelection(ids, ids[0] ?? null);
    this.onStatus(this.t('w12.obj.selectedCount', { count: ids.length }));
  }

  selectSameKind() {
    if (!this.primaryId) {
      if (this._filterKind !== 'all') this.selectByKind(this._filterKind);
      return;
    }
    const node = this.findNodeById(this.primaryId);
    this.selectByKind(classifyNodeKind(node));
  }

  _selectNodesInClientRect(clientBox, { additive = false } = {}) {
    const ctx = this.getStageContext();
    const stage = ctx?.stage;
    const svg = this.gizmoSvgEl;
    if (!stage || !svg) return;
    const rect = svg.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const W = ctx.width > 0 ? ctx.width : 1920;
    const H = ctx.height > 0 ? ctx.height : 1080;
    const fps = ctx.fps > 0 ? ctx.fps : 60;
    const t = (ctx.currentFrame || 0) / fps;
    const camera = ctx.camera ?? stage.camera;

    const sx0 = ((clientBox.left - rect.left) / rect.width) * W;
    const sy0 = ((clientBox.top - rect.top) / rect.height) * H;
    const sx1 = ((clientBox.right - rect.left) / rect.width) * W;
    const sy1 = ((clientBox.bottom - rect.top) / rect.height) * H;

    const hits = [];
    for (const entry of this.collectStageNodes()) {
      if (this.isNodeLocked(entry.id) || this.isNodeHidden(entry.id) || entry.node.visible === false) continue;
      let b;
      try {
        b = entry.node.getScreenBounds?.(camera, W, H, t);
      } catch {
        continue;
      }
      if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) continue;
      const bw = Number.isFinite(b.width) ? b.width : 0;
      const bh = Number.isFinite(b.height) ? b.height : 0;
      const intersects = b.x <= sx1 && (b.x + bw) >= sx0 && b.y <= sy1 && (b.y + bh) >= sy0;
      if (intersects) hits.push(entry.id);
    }

    if (additive) {
      const merged = new Set(this.selectedIds);
      for (const id of hits) merged.add(id);
      this.setMultiSelection([...merged], hits[0] ?? this.primaryId);
    } else {
      this.setMultiSelection(hits, hits[0] ?? null);
    }
  }

  syncExternalSelection(nodeId) {
    if (!nodeId) {
      if (this.selectedIds.size <= 1) {
        this.selectedIds.clear();
        this.primaryId = null;
        this._syncSelectionUi();
      }
      return;
    }
    const id = nfc(nodeId);
    if (this.selectedIds.has(id)) {
      this.primaryId = id;
    } else {
      this.selectedIds.clear();
      this.selectedIds.add(id);
      this.primaryId = id;
    }
    this._syncSelectionUi();
  }

  _syncSelectionUi() {
    const count = this.selectedIds.size;
    if (this._selCountBadge) {
      this._selCountBadge.textContent = String(count);
    }
    if (this._btnLock) {
      const anyLocked = [...this.selectedIds].some((id) => this.isNodeLocked(id));
      this._btnLock.setAttribute('aria-pressed', String(anyLocked));
    }
    if (this._btnHide) {
      const anyHidden = [...this.selectedIds].some((id) => this.isNodeHidden(id));
      this._btnHide.setAttribute('aria-pressed', String(anyHidden));
    }
    if (this._btnIsolate) {
      this._btnIsolate.setAttribute('aria-pressed', String(this._isolatedIds !== null));
    }

    // Highlight multi-selected items using CSS class (keeps single-click ARIA intact)
    if (this.outlinerListEl) {
      for (const itemEl of this.outlinerListEl.querySelectorAll('[data-outliner-node-id]')) {
        const nid = nfc(itemEl.dataset.outlinerNodeId);
        itemEl.classList.toggle('is-multi-selected', this.selectedIds.size >= 2 && this.selectedIds.has(nid));
      }
    }

    // Tier badge for primary node
    if (this._tierBadge) {
      if (this.primaryId) {
        const node = this.findNodeById(this.primaryId);
        const tier = classifyEditabilityTier(node);
        const key = tier === 'studio' ? 'w12.obj.tierStudio' : tier === 'code-guarded' ? 'w12.obj.tierCodeGuarded' : 'w12.obj.tierDirect';
        this._tierBadge.textContent = this.t(key);
        this._tierBadge.dataset.tier = tier;
        this._tierBadge.hidden = false;
      } else {
        this._tierBadge.hidden = true;
      }
    }

    this._syncBatchInspector();
  }

  /* ======================== Batch Multi-Object Inspector ======================== */

  _syncBatchInspector() {
    if (!this._batchSectionEl) return;
    const ids = [...this.selectedIds];
    if (ids.length < 2) {
      this._batchSectionEl.hidden = true;
      return;
    }
    this._batchSectionEl.hidden = false;
    this._batchCountEl.textContent = String(ids.length);

    const nodes = ids.map((id) => this.findNodeById(id)).filter(Boolean);
    const mixedLabel = this.t('w12.batch.mixed');

    const checkUniform = (getter) => {
      if (nodes.length === 0) return { mixed: false, value: '' };
      const first = getter(nodes[0]);
      for (let i = 1; i < nodes.length; i += 1) {
        if (getter(nodes[i]) !== first) return { mixed: true, value: '' };
      }
      return { mixed: false, value: first };
    };

    const contentOv = this.getContentSidecar?.()?.nodeOverrides || {};
    const addedById = new Map((this.getContentSidecar?.()?.addedNodes || []).map((a) => [nfc(a?.id), a]));
    const getNodeTiming = (n, key) => {
      const nid = nfc(n?.id);
      const ov = contentOv[nid];
      if (ov && Number.isFinite(ov[key])) return roundTo(ov[key], 2);
      const added = addedById.get(nid);
      if (added && Number.isFinite(added[key])) return roundTo(added[key], 2);
      const legacyKey = key === 'enterAt' ? 'enterTime' : 'exitTime';
      if (Number.isFinite(n?.meta?.fremion?.[legacyKey])) return roundTo(n.meta.fremion[legacyKey], 2);
      return '';
    };

    const op = checkUniform((n) => roundTo(Number.isFinite(n.opacity) ? n.opacity : 1, 2));
    const sc = checkUniform((n) => roundTo(Number.isFinite(n.scaleX) ? n.scaleX : 1, 2));
    const rot = checkUniform((n) => roundTo((Number.isFinite(n.rotation) ? n.rotation : 0) * (180 / Math.PI), 1));
    const col = checkUniform((n) => nfc(n.color || n.fill || n.stroke || ''));
    const ent = checkUniform((n) => getNodeTiming(n, 'enterAt'));
    const ext = checkUniform((n) => getNodeTiming(n, 'exitAt'));

    this._batchInitial = {
      opacity: op.mixed ? null : String(op.value),
      scale: sc.mixed ? null : String(sc.value),
      rotation: rot.mixed ? null : String(rot.value),
      color: col.mixed ? null : String(col.value),
      enter: ent.mixed ? null : String(ent.value),
      exit: ext.mixed ? null : String(ext.value),
    };

    this._batchDxInput.value = '0';
    this._batchDyInput.value = '0';
    this._batchOpacityInput.value = op.mixed ? '' : String(op.value);
    this._batchOpacityInput.setAttribute('placeholder', op.mixed ? mixedLabel : '1');
    this._batchScaleInput.value = sc.mixed ? '' : String(sc.value);
    this._batchScaleInput.setAttribute('placeholder', sc.mixed ? mixedLabel : '1');
    this._batchRotInput.value = rot.mixed ? '' : String(rot.value);
    this._batchRotInput.setAttribute('placeholder', rot.mixed ? mixedLabel : '0');
    this._batchColorInput.value = col.mixed ? '' : String(col.value);
    this._batchColorInput.setAttribute('placeholder', col.mixed ? mixedLabel : '#EAB308');
    this._batchEnterInput.value = ent.mixed ? '' : String(ent.value);
    this._batchEnterInput.setAttribute('placeholder', ent.mixed ? mixedLabel : '0.0');
    this._batchExitInput.value = ext.mixed ? '' : String(ext.value);
    this._batchExitInput.setAttribute('placeholder', ext.mixed ? mixedLabel : '5.0');

    const anyMixed = op.mixed || sc.mixed || rot.mixed || col.mixed || ent.mixed || ext.mixed;
    const lockedCount = ids.filter((id) => this.isNodeLocked(id)).length;
    if (lockedCount > 0) {
      this._batchMixedHint.textContent = this.t('w12.batch.lockedSkipped', { count: lockedCount });
    } else {
      this._batchMixedHint.textContent = anyMixed ? this.t('w12.batch.mixedHint') : this.t('w12.batch.readyHint');
    }
  }

  async applyBatchEdits() {
    const ids = [...this.selectedIds];
    if (ids.length < 2) return;
    const unlockedIds = ids.filter((id) => !this.isNodeLocked(id));
    if (unlockedIds.length === 0) {
      this.onStatus(this.t('w12.obj.allLocked'), true);
      return;
    }

    const init = this._batchInitial || {};
    const dxRaw = Number(this._batchDxInput.value || 0);
    const dyRaw = Number(this._batchDyInput.value || 0);
    const hasDx = Number.isFinite(dxRaw) && dxRaw !== 0;
    const hasDy = Number.isFinite(dyRaw) && dyRaw !== 0;
    const opStr = this._batchOpacityInput.value.trim();
    const scStr = this._batchScaleInput.value.trim();
    const rotStr = this._batchRotInput.value.trim();
    const colStr = nfc(this._batchColorInput.value.trim());
    const enterStr = this._batchEnterInput.value.trim();
    const exitStr = this._batchExitInput.value.trim();

    const opChanged = opStr !== '' && opStr !== init.opacity && Number.isFinite(Number(opStr));
    const scChanged = scStr !== '' && scStr !== init.scale && Number.isFinite(Number(scStr)) && Number(scStr) > 0;
    const rotChanged = rotStr !== '' && rotStr !== init.rotation && Number.isFinite(Number(rotStr));
    const colChanged = colStr !== '' && colStr !== init.color;
    const enterChanged = enterStr !== '' && enterStr !== init.enter && Number.isFinite(Number(enterStr));
    const exitChanged = exitStr !== '' && exitStr !== init.exit && Number.isFinite(Number(exitStr));

    const layoutPatches = [];
    const contentOverrides = {};
    let touchedCount = 0;

    for (const id of unlockedIds) {
      const node = this.findNodeById(id);
      if (!node) continue;
      const layoutPatch = {};
      if (hasDx) layoutPatch.x = roundTo((Number.isFinite(node.x) ? node.x : 0) + dxRaw, 2);
      if (hasDy) layoutPatch.y = roundTo((Number.isFinite(node.y) ? node.y : 0) + dyRaw, 2);
      if (scChanged) {
        const s = roundTo(Number(scStr), 3);
        layoutPatch.scaleX = s;
        layoutPatch.scaleY = s;
      }
      if (rotChanged) {
        layoutPatch.rotation = roundTo((Number(rotStr) * Math.PI) / 180, 4);
      }

      const contentPatch = {};
      if (opChanged) {
        contentPatch.opacity = Math.max(0, Math.min(1, roundTo(Number(opStr), 3)));
      }
      if (colChanged) {
        contentPatch.color = colStr;
      }
      if (enterChanged) {
        contentPatch.enterAt = Math.max(0, roundTo(Number(enterStr), 3));
      }
      if (exitChanged) {
        contentPatch.exitAt = Math.max(0, roundTo(Number(exitStr), 3));
      }

      let touched = false;
      if (Object.keys(layoutPatch).length > 0) {
        layoutPatches.push({ id, patch: layoutPatch });
        touched = true;
      }
      if (Object.keys(contentPatch).length > 0) {
        contentOverrides[id] = contentPatch;
        touched = true;
      }
      if (touched) touchedCount += 1;
    }

    if (touchedCount === 0) {
      this.onStatus(this.t('w12.obj.noChanges'));
      return;
    }
    if (this.onCommitCombinedBatch && layoutPatches.length > 0 && Object.keys(contentOverrides).length > 0) {
      await this.onCommitCombinedBatch(
        layoutPatches,
        contentOverrides,
        `Batch edit ${touchedCount} nodes`,
      );
    } else {
      if (layoutPatches.length > 0) {
        await this.onCommitLayoutPatch(layoutPatches, `Batch edit ${layoutPatches.length} nodes`);
      }
      if (Object.keys(contentOverrides).length > 0) {
        await this.onCommitContentPatch(contentOverrides, `Batch style/timing ${Object.keys(contentOverrides).length} nodes`);
      }
    }
    this._syncBatchInspector();
    this.onStatus(this.t('w12.batch.applied', { count: touchedCount }));
  }

  /* ======================== Filter & Badges on Outliner Rows ======================== */

  applyOutlinerFilterAndBadges() {
    if (!this.outlinerListEl) return;
    const rows = this.outlinerListEl.querySelectorAll('[data-outliner-node-id]');
    const activeGroupSet = this._filterGroupId !== 'all'
      ? this._collectGroupMemberIdsRecursive(this._filterGroupId)
      : null;

    for (const itemEl of rows) {
      const nid = nfc(itemEl.dataset.outlinerNodeId);
      const node = this.findNodeById(nid);
      const kind = classifyNodeKind(node);
      const tier = classifyEditabilityTier(node);
      const locked = this.isNodeLocked(nid);
      const hidden = this.isNodeHidden(nid);

      let show = true;
      if (this._filterKind !== 'all' && kind !== this._filterKind) show = false;
      if (this._filterState === 'visible' && hidden) show = false;
      if (this._filterState === 'hidden' && !hidden) show = false;
      if (this._filterState === 'locked' && !locked) show = false;
      if (this._filterState === 'studio' && tier !== 'studio') show = false;
      if (this._filterState === 'code-guarded' && tier !== 'code-guarded') show = false;
      if (activeGroupSet && !activeGroupSet.has(nid)) show = false;

      const wrap = itemEl.closest('[role="none"]');
      if (wrap) wrap.hidden = !show;

      itemEl.classList.toggle('is-w12-locked', locked);
      itemEl.classList.toggle('is-w12-hidden-state', hidden);
      itemEl.dataset.w12Tier = tier;
      itemEl.dataset.w12Kind = kind;
    }
  }

  _collectGroupMemberIdsRecursive(groupId) {
    const out = new Set();
    const groups = this.workspace.groups || [];
    const queue = [groupId];
    const visited = new Set();
    while (queue.length > 0) {
      const gid = queue.shift();
      if (visited.has(gid)) continue;
      visited.add(gid);
      const grp = groups.find((g) => g.id === gid);
      if (!grp) continue;
      for (const m of grp.memberNodeIds || []) out.add(m);
      for (const child of groups) {
        if (child.parentGroupId === gid) queue.push(child.id);
      }
    }
    return out;
  }

  /* ======================== Nested Groups & Hierarchy ======================== */

  async groupSelection({ parentGroupId = null, name = '' } = {}) {
    const ids = [...this.selectedIds];
    if (ids.length === 0) return null;
    const groups = (this.workspace.groups || []).map((g) => ({ ...g, memberNodeIds: [...g.memberNodeIds] }));
    const nextIdx = groups.length + 1;
    const id = this._nextId(`grp-${this.workspace.seq + 1}-${nextIdx}`);
    const newGroup = {
      id,
      name: nfc(name).trim() || `${this.t('w12.obj.groupPrefix')} ${nextIdx}`,
      parentGroupId: parentGroupId && groups.some((g) => g.id === parentGroupId) ? parentGroupId : null,
      memberNodeIds: ids,
      collapsed: false,
      locked: false,
      hidden: false,
      order: groups.length,
    };
    const candidate = [...groups, newGroup];
    if (hasGroupCycle(candidate)) {
      this.onStatus(this.t('w12.obj.groupCycleErr'), true);
      return null;
    }
    await this.patchWorkspace({ groups: candidate });
    this.onStatus(this.t('w12.obj.grouped', { name: newGroup.name, count: ids.length }));
    return newGroup;
  }

  async ungroupSelection() {
    const ids = this.selectedIds;
    if (ids.size === 0) return;
    const groups = this.workspace.groups || [];
    const targetIds = new Set();
    for (const g of groups) {
      if ((g.memberNodeIds || []).some((m) => ids.has(m))) targetIds.add(g.id);
    }
    if (targetIds.size === 0) return;
    const remaining = groups
      .filter((g) => !targetIds.has(g.id))
      .map((g) => ({
        ...g,
        parentGroupId: targetIds.has(g.parentGroupId) ? null : g.parentGroupId,
      }));
    await this.patchWorkspace({ groups: remaining });
    this.onStatus(this.t('w12.obj.ungrouped', { count: targetIds.size }));
  }

  async renameGroup(groupId, nextName) {
    const clean = nfc(nextName).trim();
    if (!clean) return;
    await this.patchWorkspace((ws) => ({
      groups: (ws.groups || []).map((g) => (g.id === groupId ? { ...g, name: clean } : g)),
    }));
  }

  async reparentGroup(groupId, nextParentId) {
    const pid = nextParentId || null;
    let cycleErr = false;
    await this.patchWorkspace((ws) => {
      const groups = (ws.groups || []).map((g) => (g.id === groupId ? { ...g, parentGroupId: pid } : g));
      if (hasGroupCycle(groups)) {
        cycleErr = true;
        return null;
      }
      return { groups };
    });
    if (cycleErr) {
      this.onStatus(this.t('w12.obj.groupCycleErr'), true);
    }
  }

  async toggleGroupFlag(groupId, flag) {
    await this.patchWorkspace((ws) => ({
      groups: (ws.groups || []).map((g) => (g.id === groupId ? { ...g, [flag]: !g[flag] } : g)),
    }));
  }

  async deleteGroup(groupId) {
    if (this._filterGroupId === groupId) this._filterGroupId = 'all';
    await this.patchWorkspace((ws) => ({
      groups: (ws.groups || [])
        .filter((g) => g.id !== groupId)
        .map((g) => (g.parentGroupId === groupId ? { ...g, parentGroupId: null } : g)),
    }));
  }

  _syncGroupFilterOptions() {
    if (!this._groupFilterEl) return;
    clearEl(this._groupFilterEl);
    this._groupFilterEl.appendChild(el('option', { value: 'all', text: this.t('w12.obj.groupAll'), selected: this._filterGroupId === 'all' }));
    for (const g of this.workspace.groups || []) {
      this._groupFilterEl.appendChild(el('option', { value: g.id, text: g.name, selected: this._filterGroupId === g.id }));
    }
  }

  _renderGroupsPanel() {
    if (!this._groupsPanelEl || !this._groupsListEl) return;
    const groups = this.workspace.groups || [];
    if (groups.length === 0) {
      this._groupsPanelEl.hidden = true;
      clearEl(this._groupsListEl);
      return;
    }
    this._groupsPanelEl.hidden = false;
    clearEl(this._groupsListEl);
    for (const g of groups) {
      const depth = this._groupDepth(g.id);
      const row = el('div', {
        className: 'fm-w12-group-row',
        dataset: { w12GroupId: g.id, depth: String(depth) },
      });
      if (this._renamingGroupId === g.id) {
        const inp = el('input', {
          type: 'text',
          className: 'fm-w12-input fm-w12-group-rename-input',
          value: g.name,
          maxlength: '120',
          dataset: { w12GroupRenameInput: g.id },
          'aria-label': this.t('w12.obj.renameGroup'),
          on: {
            keydown: (ev) => {
              if (ev.key === 'Enter') {
                ev.preventDefault();
                this._renamingGroupId = null;
                this.renameGroup(g.id, inp.value);
              } else if (ev.key === 'Escape') {
                ev.preventDefault();
                this._renamingGroupId = null;
                this._renderGroupsPanel();
              }
            },
            blur: () => {
              if (this._renamingGroupId === g.id) {
                this._renamingGroupId = null;
                this._renderGroupsPanel();
              }
            },
          },
        });
        row.appendChild(inp);
        queueMicrotask(() => inp.focus?.());
      } else {
        const selBtn = el('button', {
          type: 'button',
          className: 'fm-w12-group-name-btn',
          text: `${depth > 0 ? '↳ ' : ''}${g.name} (${g.memberNodeIds?.length || 0})`,
          on: {
            click: () => this.setMultiSelection([...this._collectGroupMemberIdsRecursive(g.id)]),
            dblclick: () => {
              this._renamingGroupId = g.id;
              this._renderGroupsPanel();
            },
          },
        });
        row.appendChild(selBtn);
      }
      const renameBtn = el('button', {
        type: 'button',
        className: 'fm-w12-chip-btn',
        text: '✎',
        dataset: { w12GroupRenameBtn: g.id },
        title: this.t('w12.obj.renameGroup'),
        'aria-label': this.t('w12.obj.renameGroup'),
        on: {
          click: () => {
            this._renamingGroupId = g.id;
            this._renderGroupsPanel();
          },
        },
      });
      const lockBtn = el('button', {
        type: 'button',
        className: 'fm-w12-chip-btn',
        text: g.locked ? 'L+' : 'L',
        'aria-pressed': String(Boolean(g.locked)),
        title: this.t('w12.obj.lockGroupShort'),
        'aria-label': this.t('w12.obj.lockGroupShort'),
        on: { click: () => this.toggleGroupFlag(g.id, 'locked') },
      });
      const hideBtn = el('button', {
        type: 'button',
        className: 'fm-w12-chip-btn',
        text: g.hidden ? 'H+' : 'H',
        'aria-pressed': String(Boolean(g.hidden)),
        title: this.t('w12.obj.hideGroupShort'),
        'aria-label': this.t('w12.obj.hideGroupShort'),
        on: { click: () => this.toggleGroupFlag(g.id, 'hidden') },
      });
      const delBtn = el('button', {
        type: 'button',
        className: 'fm-w12-chip-btn',
        text: '×',
        title: this.t('w12.obj.ungroupTitle'),
        'aria-label': this.t('w12.obj.ungroupTitle'),
        on: { click: () => this.deleteGroup(g.id) },
      });
      row.append(renameBtn, lockBtn, hideBtn, delBtn);

      if (groups.length >= 2) {
        const parentSel = el('select', {
          className: 'fm-w12-select fm-w12-group-reparent',
          dataset: { w12GroupParentSelect: g.id },
          'aria-label': this.t('w12.obj.reparentGroup'),
          on: { change: () => this.reparentGroup(g.id, parentSel.value || null) },
        });
        parentSel.appendChild(el('option', {
          value: '',
          text: this.t('w12.obj.groupRoot'),
          selected: !g.parentGroupId,
        }));
        for (const cand of groups) {
          if (cand.id === g.id) continue;
          parentSel.appendChild(el('option', {
            value: cand.id,
            text: `↳ ${cand.name}`,
            selected: g.parentGroupId === cand.id,
          }));
        }
        row.appendChild(parentSel);
      }

      this._groupsListEl.appendChild(row);
    }
  }

  _groupDepth(groupId) {
    let d = 0;
    const seen = new Set();
    let cur = (this.workspace.groups || []).find((g) => g.id === groupId)?.parentGroupId || null;
    while (cur && !seen.has(cur) && d < 8) {
      seen.add(cur);
      d += 1;
      cur = (this.workspace.groups || []).find((g) => g.id === cur)?.parentGroupId || null;
    }
    return d;
  }

  /* ======================== Selection Sets ======================== */

  async saveSelectionSet(rawName) {
    const ids = [...this.selectedIds];
    if (ids.length === 0) {
      this.onStatus(this.t('w12.obj.selectSomethingFirst'), true);
      return null;
    }
    const sets = (this.workspace.selectionSets || []).map((s) => ({ ...s, nodeIds: [...s.nodeIds] }));
    const nextIdx = sets.length + 1;
    const name = nfc(rawName).trim() || `${this.t('w12.obj.setPrefix')} ${nextIdx}`;
    const newSet = { id: this._nextId(`set-${this.workspace.seq + 1}-${nextIdx}`), name, nodeIds: ids };
    if (this._setNameInput) this._setNameInput.value = '';
    await this.patchWorkspace({ selectionSets: [...sets, newSet] });
    this.onStatus(this.t('w12.obj.setSaved', { name }));
    return newSet;
  }

  recallSelectionSet(setId) {
    const s = (this.workspace.selectionSets || []).find((x) => x.id === setId);
    if (!s) return;
    this.setMultiSelection(s.nodeIds || [], s.nodeIds?.[0] ?? null);
    this.onStatus(this.t('w12.obj.setRecalled', { name: s.name, count: s.nodeIds?.length || 0 }));
  }

  async deleteSelectionSet(setId) {
    const remaining = (this.workspace.selectionSets || []).filter((s) => s.id !== setId);
    await this.patchWorkspace({ selectionSets: remaining });
  }

  _renderSelectionSets() {
    if (!this._setsListEl) return;
    clearEl(this._setsListEl);
    for (const s of this.workspace.selectionSets || []) {
      const chip = el('span', { className: 'fm-w12-set-chip', dataset: { w12SetId: s.id } });
      const recallBtn = el('button', {
        type: 'button',
        className: 'fm-w12-set-recall',
        text: `${s.name} (${s.nodeIds?.length || 0})`,
        on: { click: () => this.recallSelectionSet(s.id) },
      });
      const delBtn = el('button', {
        type: 'button',
        className: 'fm-w12-set-del',
        text: '×',
        'aria-label': this.t('w12.obj.deleteSet'),
        on: { click: () => this.deleteSelectionSet(s.id) },
      });
      chip.append(recallBtn, delBtn);
      this._setsListEl.appendChild(chip);
    }
  }

  /* ======================== Lock, Hide, Isolate, Focus, Z-Order ======================== */

  async toggleLockSelection() {
    const ids = [...this.selectedIds];
    if (ids.length === 0) return;
    const allEffectiveLocked = ids.every((id) => this.isNodeLocked(id));
    const targetLocked = !allEffectiveLocked;
    const nodeStates = {};
    for (const id of ids) nodeStates[id] = { locked: targetLocked };
    await this.patchWorkspace({ nodeStates });
    this._syncSelectionUi();
    if (!targetLocked) {
      const stillGroupLocked = ids.filter((id) => this.isNodeLocked(id)).length;
      if (stillGroupLocked > 0) {
        this.onStatus(this.t('w12.obj.groupLockedHint', { count: stillGroupLocked }), true);
        return;
      }
    }
    this.onStatus(this.t(targetLocked ? 'w12.obj.lockedStatus' : 'w12.obj.unlockedStatus', { count: ids.length }));
  }

  async toggleHideSelection() {
    const ids = [...this.selectedIds];
    if (ids.length === 0) return;
    const unlockedIds = ids.filter((id) => !this.isNodeLocked(id));
    if (unlockedIds.length === 0) {
      this.onStatus(this.t('w12.obj.allLocked'), true);
      return;
    }
    const targetHidden = !unlockedIds.every((id) => Boolean(this.workspace.nodeStates?.[id]?.hidden));
    const nodeStates = {};
    for (const id of unlockedIds) nodeStates[id] = { hidden: targetHidden };
    await this.patchWorkspace({ nodeStates });
    this._syncSelectionUi();
    this.onStatus(this.t(targetHidden ? 'w12.obj.hiddenStatus' : 'w12.obj.shownStatus', { count: unlockedIds.length }));
  }

  toggleIsolateSelection() {
    if (this._isolatedIds !== null) {
      this.exitIsolate();
      return;
    }
    if (this.selectedIds.size === 0) return;
    this._isolatedIds = new Set(this.selectedIds);
    this.applyNodeStatesToStage();
    this._syncIsolateBanner();
    this._syncSelectionUi();
  }

  exitIsolate() {
    this._isolatedIds = null;
    this.applyNodeStatesToStage();
    this._syncIsolateBanner();
    this._syncSelectionUi();
  }

  _syncIsolateBanner() {
    if (!this._isolateBannerEl) return;
    if (this._isolatedIds === null) {
      this._isolateBannerEl.hidden = true;
      return;
    }
    this._isolateBannerEl.hidden = false;
    this._isolateBannerText.textContent = this.t('w12.obj.isolateBanner', { count: this._isolatedIds.size });
  }

  focusSelection() {
    const ids = [...this.selectedIds];
    if (ids.length === 0) return;
    this.onFocusNode(ids);
  }

  async changeZOrder(op) {
    const ids = [...this.selectedIds];
    if (ids.length === 0) return;
    const all = this.collectStageNodes();
    const zById = new Map();
    const zValues = [];
    for (let i = 0; i < all.length; i += 1) {
      const e = all[i];
      const effZ = Number.isFinite(this.workspace.nodeStates?.[e.id]?.zOrder)
        ? this.workspace.nodeStates[e.id].zOrder
        : (Number.isFinite(e.node.zIndex) ? e.node.zIndex : i);
      zById.set(e.id, effZ);
      zValues.push(effZ);
    }
    const maxZ = zValues.length ? Math.max(...zValues) : 0;
    const minZ = zValues.length ? Math.min(...zValues) : 0;
    const orderedIds = [...ids].sort((a, b) => (zById.get(a) ?? 0) - (zById.get(b) ?? 0));
    const nodeStates = {};
    orderedIds.forEach((id, idx) => {
      const curZ = zById.get(id) ?? 0;
      let nextZ = curZ;
      if (op === 'front') nextZ = maxZ + 1 + idx;
      else if (op === 'up') nextZ = curZ + 1;
      else if (op === 'down') nextZ = curZ - 1;
      else if (op === 'back') nextZ = minZ - orderedIds.length + idx;
      nodeStates[id] = { zOrder: roundTo(nextZ, 0) };
    });
    await this.patchWorkspace({ nodeStates });
    this.onStatus(this.t('w12.obj.zUpdated', { count: ids.length }));
  }

  /* ======================== Clipboard Actions ======================== */

  copySelection() {
    const ids = [...this.selectedIds];
    if (ids.length === 0) return;
    const addedById = new Map((this.getContentSidecar?.()?.addedNodes || []).map((a) => [nfc(a?.id), a]));
    this._clipboard = ids.map((id) => {
      const added = addedById.get(id);
      if (added) return { ...added, sourceId: id, cut: false };
      const node = this.findNodeById(id);
      return {
        sourceId: id,
        type: nfc(node?.constructor?.name || node?.type || 'Node'),
        x: Number.isFinite(node?.x) ? node.x : 0,
        y: Number.isFinite(node?.y) ? node.y : 0,
        text: typeof node?.text === 'string' ? nfc(node.text) : '',
        latex: typeof node?.latex === 'string' ? nfc(node.latex) : '',
        color: typeof node?.color === 'string' ? node.color : '',
        fill: typeof node?.fill === 'string' ? node.fill : '',
        stroke: typeof node?.stroke === 'string' ? node.stroke : '',
        strokeWidth: Number.isFinite(node?.strokeWidth) ? node.strokeWidth : undefined,
        fontSize: Number.isFinite(node?.fontSize) ? node.fontSize : undefined,
        width: Number.isFinite(node?.width) ? node.width : undefined,
        height: Number.isFinite(node?.height) ? node.height : undefined,
        radius: Number.isFinite(node?.radius) ? node.radius : undefined,
        cut: false,
      };
    });
    this.onStatus(this.t('w12.obj.copied', { count: this._clipboard.length }));
  }

  async cutSelection() {
    const ids = [...this.selectedIds];
    if (ids.length === 0) return;
    const unlockedIds = ids.filter((id) => !this.isNodeLocked(id));
    if (unlockedIds.length === 0) {
      this.onStatus(this.t('w12.obj.allLocked'), true);
      return;
    }
    const addedById = new Map((this.getContentSidecar?.()?.addedNodes || []).map((a) => [nfc(a?.id), a]));
    this._clipboard = unlockedIds.map((id) => {
      const added = addedById.get(id);
      if (added) return { ...added, sourceId: id, cut: true };
      const node = this.findNodeById(id);
      return {
        sourceId: id,
        type: nfc(node?.constructor?.name || node?.type || 'Node'),
        x: Number.isFinite(node?.x) ? node.x : 0,
        y: Number.isFinite(node?.y) ? node.y : 0,
        text: typeof node?.text === 'string' ? nfc(node.text) : '',
        latex: typeof node?.latex === 'string' ? nfc(node.latex) : '',
        color: typeof node?.color === 'string' ? node.color : '',
        fill: typeof node?.fill === 'string' ? node.fill : '',
        stroke: typeof node?.stroke === 'string' ? node.stroke : '',
        strokeWidth: Number.isFinite(node?.strokeWidth) ? node.strokeWidth : undefined,
        fontSize: Number.isFinite(node?.fontSize) ? node.fontSize : undefined,
        width: Number.isFinite(node?.width) ? node.width : undefined,
        height: Number.isFinite(node?.height) ? node.height : undefined,
        radius: Number.isFinite(node?.radius) ? node.radius : undefined,
        cut: true,
      };
    });
    const nodeStates = {};
    for (const id of unlockedIds) nodeStates[id] = { hidden: true };
    await this.patchWorkspace({ nodeStates });
    this._syncSelectionUi();
    this.onStatus(this.t('w12.obj.copied', { count: this._clipboard.length }));
  }

  async pasteClipboard() {
    if (this._clipboard.length === 0) return;
    const cutSourceIds = this._clipboard
      .filter((c) => c.cut && c.sourceId && !this.isNodeLocked(c.sourceId))
      .map((c) => c.sourceId);
    const count = await this.onPasteNodes(this._clipboard.map((c) => ({ ...c, x: (c.x || 0) + 24, y: (c.y || 0) + 24 })));
    if (Number(count) > 0) {
      if (cutSourceIds.length > 0) {
        const deletedCount = await this.onDeleteNodes(cutSourceIds);
        if (Number(deletedCount) > 0) {
          const clearHidden = {};
          for (const id of cutSourceIds) clearHidden[id] = { hidden: false };
          await this.patchWorkspace({ nodeStates: clearHidden });
          this._clipboard = this._clipboard.map((c) => ({ ...c, cut: false }));
        }
      }
      this.onStatus(this.t('w12.obj.pasted', { count: Number(count) }));
    } else {
      this.onStatus(this.t('w12.obj.pasteEmpty'), true);
    }
  }

  async duplicateSelection() {
    const ids = [...this.selectedIds];
    if (ids.length === 0) return;
    const count = await this.onDuplicateNodes(ids);
    if (Number(count) > 0) {
      this.onStatus(this.t('w12.obj.duplicated', { count: Number(count) }));
    } else {
      this.onStatus(this.t('w12.obj.duplicateEmpty'), true);
    }
  }

  async deleteSelection() {
    const ids = [...this.selectedIds].filter((id) => !this.isNodeLocked(id));
    if (ids.length === 0) {
      this.onStatus(this.t('w12.obj.allLocked'), true);
      return;
    }
    const count = await this.onDeleteNodes(ids);
    if (Number(count) > 0) {
      const deletedSet = new Set(ids);
      const remaining = [...this.selectedIds].filter((id) => !deletedSet.has(id));
      this.setMultiSelection(remaining, deletedSet.has(this.primaryId) ? (remaining[0] ?? null) : this.primaryId);
      this.onStatus(this.t('w12.obj.deleted', { count: Number(count) }));
    } else {
      this.onStatus(this.t('w12.obj.noDeletable'), true);
    }
  }

  /* ======================== Accessible Context Menu ======================== */

  openContextMenu(clientX, clientY, restoreFocusEl = null) {
    if (!this._contextMenuEl) return;
    this._menuPrevFocus = restoreFocusEl || document.activeElement;
    clearEl(this._contextMenuEl);
    const hasSel = this.selectedIds.size > 0;
    const tr = this.t;
    const actions = [
      { id: 'group', label: tr('w12.menu.group'), disabled: !hasSel, run: () => this.groupSelection() },
      { id: 'ungroup', label: tr('w12.menu.ungroup'), disabled: !hasSel, run: () => this.ungroupSelection() },
      { id: 'duplicate', label: tr('w12.menu.duplicate'), disabled: !hasSel, run: () => this.duplicateSelection() },
      { id: 'copy', label: tr('w12.menu.copy'), disabled: !hasSel, run: () => this.copySelection() },
      { id: 'cut', label: tr('w12.menu.cut'), disabled: !hasSel, run: () => this.cutSelection() },
      { id: 'paste', label: tr('w12.menu.paste'), disabled: this._clipboard.length === 0, run: () => this.pasteClipboard() },
      { id: 'replace', label: tr('w12.menu.replace'), disabled: !this.primaryId, run: () => this.onReplaceNode(this.primaryId) },
      { id: 'lock', label: tr('w12.menu.lock'), disabled: !hasSel, run: () => this.toggleLockSelection() },
      { id: 'hide', label: tr('w12.menu.hide'), disabled: !hasSel, run: () => this.toggleHideSelection() },
      { id: 'isolate', label: tr('w12.menu.isolate'), disabled: !hasSel && !this._isolatedIds, run: () => this.toggleIsolateSelection() },
      { id: 'focus', label: tr('w12.menu.focus'), disabled: !hasSel, run: () => this.focusSelection() },
      { id: 'z-up', label: tr('w12.menu.zUp'), disabled: !hasSel, run: () => this.changeZOrder('up') },
      { id: 'z-down', label: tr('w12.menu.zDown'), disabled: !hasSel, run: () => this.changeZOrder('down') },
      { id: 'delete', label: tr('w12.menu.delete'), disabled: !hasSel, danger: true, run: () => this.deleteSelection() },
    ];

    for (const act of actions) {
      const btn = el('button', {
        type: 'button',
        role: 'menuitem',
        tabindex: '-1',
        disabled: Boolean(act.disabled),
        className: `fm-w12-menu-item${act.danger ? ' is-danger' : ''}`,
        dataset: { w12MenuAction: act.id },
        text: act.label,
        on: {
          click: () => {
            this.closeContextMenu({ restoreFocus: true });
            act.run();
          },
        },
      });
      this._contextMenuEl.appendChild(btn);
    }

    this._contextMenuEl.style.setProperty('--menu-x', `${Math.max(4, clientX)}px`);
    this._contextMenuEl.style.setProperty('--menu-y', `${Math.max(4, clientY)}px`);
    this._contextMenuEl.hidden = false;
    const menuRect = this._contextMenuEl.getBoundingClientRect?.() || { width: 210, height: 380 };
    const menuW = menuRect.width > 0 ? menuRect.width : 210;
    const menuH = menuRect.height > 0 ? menuRect.height : 380;
    const vw = window.innerWidth || 1440;
    const vh = window.innerHeight || 900;
    const maxX = Math.max(4, vw - menuW - 4);
    const maxY = Math.max(4, vh - menuH - 4);
    this._contextMenuEl.style.setProperty('--menu-x', `${Math.max(4, Math.min(maxX, clientX))}px`);
    this._contextMenuEl.style.setProperty('--menu-y', `${Math.max(4, Math.min(maxY, clientY))}px`);
    this._menuOpen = true;
    this._btnMenu?.setAttribute('aria-expanded', 'true');

    const firstEnabled = this._contextMenuEl.querySelector('[role="menuitem"]:not([disabled])');
    firstEnabled?.focus();
  }

  closeContextMenu({ restoreFocus = true } = {}) {
    if (!this._menuOpen) return;
    this._menuOpen = false;
    if (this._contextMenuEl) this._contextMenuEl.hidden = true;
    this._btnMenu?.setAttribute('aria-expanded', 'false');
    if (restoreFocus && this._menuPrevFocus && typeof this._menuPrevFocus.focus === 'function') {
      this._menuPrevFocus.focus();
    }
    this._menuPrevFocus = null;
  }

  _handleMenuKeyDown(ev) {
    const items = [...(this._contextMenuEl?.querySelectorAll('[role="menuitem"]:not([disabled])') || [])];
    if (ev.key === 'Escape') {
      ev.preventDefault();
      this.closeContextMenu({ restoreFocus: true });
      return;
    }
    if (items.length === 0) return;
    const idx = items.indexOf(document.activeElement);
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      items[(idx + 1 + items.length) % items.length]?.focus();
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      items[(idx - 1 + items.length) % items.length]?.focus();
    } else if (ev.key === 'Home') {
      ev.preventDefault();
      items[0]?.focus();
    } else if (ev.key === 'End') {
      ev.preventDefault();
      items[items.length - 1]?.focus();
    }
  }

  dispose() {
    this._ac.abort();
    this._outlinerToolsEl?.remove();
    this._batchSectionEl?.remove();
    this._isolateBannerEl?.remove();
    this._marqueeBoxEl?.remove();
    this._contextMenuEl?.remove();
  }
}

export default ObjectWorkspaceController;
